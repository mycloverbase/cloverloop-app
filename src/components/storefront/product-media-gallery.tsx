"use client";

import Image from "next/image";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";
import { useEffect, useRef, useState, type TouchEvent } from "react";
import type { ProductMedia, ProductVideoMedia } from "@/lib/storefront/product-media";

declare global {
  interface Window {
    instgrm?: { Embeds: { process: () => void } };
  }
}

function InstagramEmbed({ video }: { video: ProductVideoMedia }) {
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const embedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    const container = embedRef.current;
    const observer = container ? new MutationObserver(() => {
      if (container.querySelector("iframe") && active) setStatus("ready");
    }) : null;
    if (container && observer) observer.observe(container, { childList: true, subtree: true });

    const timeout = window.setTimeout(() => {
      if (active && !container?.querySelector("iframe")) setStatus("unavailable");
    }, 12000);
    const process = () => {
      if (!active) return;
      if (window.instgrm) {
        window.instgrm.Embeds.process();
      } else {
        setStatus("unavailable");
      }
    };

    let script = document.querySelector<HTMLScriptElement>('script[src="https://www.instagram.com/embed.js"]');
    let addedScript = false;
    if (window.instgrm) {
      process();
    } else if (script) {
      script.addEventListener("load", process, { once: true });
      script.addEventListener("error", process, { once: true });
    } else {
      script = document.createElement("script");
      script.src = "https://www.instagram.com/embed.js";
      script.async = true;
      script.onload = process;
      script.onerror = process;
      document.body.appendChild(script);
      addedScript = true;
    }

    return () => {
      active = false;
      window.clearTimeout(timeout);
      observer?.disconnect();
      if (script && !addedScript) {
        script.removeEventListener("load", process);
        script.removeEventListener("error", process);
      }
    };
  }, [video.videoId, video.originalUrl]);

  return (
    <div className="product-media-instagram" ref={embedRef}>
      <div className="product-media-instagram-viewport">
        <blockquote
          className="instagram-media"
          data-instgrm-permalink={video.originalUrl}
          data-instgrm-version="14"
        >
          <a href={video.originalUrl} target="_blank" rel="noreferrer">View this post on Instagram</a>
        </blockquote>
      </div>
      {status !== "ready" ? (
        <p role="status">
          {status === "loading"
            ? "Loading Instagram preview…"
            : "This Instagram post may be private, unavailable, or not embeddable."}
        </p>
      ) : null}
      {status === "unavailable" ? (
        <a href={video.originalUrl} target="_blank" rel="noreferrer">View on Instagram</a>
      ) : null}
    </div>
  );
}

function MediaSlide({ item, name }: { item: ProductMedia | { type: "legacy-image"; url: string }; name: string }) {
  if (item.type === "image" || item.type === "legacy-image") {
    return (
      <Image
        src={item.url}
        alt={`${name} product image`}
        fill
        priority={item.type === "legacy-image" || item.position === 1}
        loading={item.type === "legacy-image" || item.position === 1 ? "eager" : "lazy"}
        sizes="(max-width: 760px) 100vw, 58vw"
      />
    );
  }
  if (item.provider === "youtube") {
    return (
      <div className="product-media-video-frame">
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${item.videoId}`}
          title={`${name} YouTube video`}
          loading="lazy"
          allow="encrypted-media; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin"
          allowFullScreen
        />
        <a href={item.originalUrl} target="_blank" rel="noreferrer">Watch on YouTube</a>
      </div>
    );
  }
  return <InstagramEmbed video={item} />;
}

function VideoThumbnail() {
  return <span className="product-media-play" aria-hidden="true"><Play size={16} fill="currentColor" /></span>;
}

function mediaKey(item: ProductMedia | { type: "legacy-image"; url: string }): string {
  if (item.type === "image") return item.path;
  if (item.type === "legacy-image") return item.url;
  return `${item.provider}:${item.videoId}`;
}

export function ProductMediaGallery({
  media,
  coverImageUrl,
  productName,
}: {
  media: ProductMedia[];
  coverImageUrl: string | null;
  productName: string;
}) {
  const items: (ProductMedia | { type: "legacy-image"; url: string })[] = media.length
    ? media
    : coverImageUrl
      ? [{ type: "legacy-image", url: coverImageUrl }]
      : [];
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const touchStart = useRef<number | null>(null);
  const hasGallery = items.length > 0;
  const foundSelection = selectedKey ? items.findIndex((item) => mediaKey(item) === selectedKey) : 0;
  const selected = foundSelection < 0 ? 0 : foundSelection;

  if (!items.length) {
    return (
      <div className="product-detail-cover" aria-hidden="true">
        <div className="product-detail-cover-placeholder">
          <span>{productName.slice(0, 1).toUpperCase()}</span>
        </div>
      </div>
    );
  }

  const current = items[selected];
  const previous = () => setSelectedKey(mediaKey(items[(selected - 1 + items.length) % items.length]));
  const next = () => setSelectedKey(mediaKey(items[(selected + 1) % items.length]));

  function onTouchStart(event: TouchEvent<HTMLDivElement>) {
    touchStart.current = event.changedTouches[0]?.clientX ?? null;
  }
  function onTouchEnd(event: TouchEvent<HTMLDivElement>) {
    const start = touchStart.current;
    const end = event.changedTouches[0]?.clientX;
    touchStart.current = null;
    if (start === null || end === undefined || Math.abs(end - start) < 45) return;
    if (end < start) next();
    else previous();
  }

  return (
    <div
      className={`product-detail-cover product-media-gallery${hasGallery ? " has-gallery" : ""}`}
      role="region"
      aria-roledescription="carousel"
      aria-label="Product media gallery"
    >
      <div
        className={`product-media-slide${current.type === "video" ? " is-video" : ""}`}
        role="group"
        aria-roledescription="slide"
        aria-label={`${selected + 1} of ${items.length}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <MediaSlide item={current} name={productName} />
      </div>
      {items.length > 1 ? (
        <>
          <button type="button" className="product-media-nav previous" onClick={previous} aria-label="Previous product media">
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
          <button type="button" className="product-media-nav next" onClick={next} aria-label="Next product media">
            <ChevronRight size={22} aria-hidden="true" />
          </button>
          <div className="product-media-thumbnails" aria-label="Choose product media">
            {items.map((item, index) => (
              <button
                type="button"
                key={mediaKey(item)}
                className={`product-media-thumbnail${selected === index ? " is-selected" : ""}`}
                onClick={() => setSelectedKey(mediaKey(item))}
                aria-label={`Show ${item.type === "video" ? `${item.provider} video` : `image ${index + 1}`}`}
                aria-current={selected === index ? "true" : undefined}
              >
                {item.type === "video" ? (
                  <VideoThumbnail />
                ) : (
                  <Image src={item.url} alt="" fill sizes="64px" loading="lazy" />
                )}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
