"use client";

import { useState } from "react";
import { Play } from "lucide-react";

const videoId = "xIfPwSpaz7s";

export function HomeStoreSetupVideo() {
  const [isPlaying, setIsPlaying] = useState(false);

  return (
    <div className="home-store-setup-video">
      <div className="home-store-setup-frame">
        {isPlaying ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&playsinline=1&rel=0`}
            title="How to set up your CloverLoop store"
            referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        ) : (
          <button
            className="home-store-setup-preview"
            type="button"
            aria-label="Play the How to set up your store video"
            onClick={() => setIsPlaying(true)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`}
              alt=""
              width={1280}
              height={720}
              loading="lazy"
            />
            <span className="home-store-setup-play-icon" aria-hidden="true">
              <Play size={26} fill="currentColor" strokeWidth={0} />
            </span>
          </button>
        )}
      </div>
      {isPlaying ? (
        <a
          className="home-store-setup-fallback"
          href={`https://www.youtube.com/watch?v=${videoId}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Having trouble playing? Watch on YouTube
        </a>
      ) : null}
    </div>
  );
}
