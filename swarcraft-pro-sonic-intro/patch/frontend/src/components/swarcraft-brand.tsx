"use client";

import { useEffect, useId, useState } from "react";

export function SwarCraftMark({ className = "" }: { className?: string }) {
  const gradientId = `swarcraft-mark-${useId().replace(/:/g, "")}`;

  return (
    <svg
      className={className}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradientId} x1="17" y1="17" x2="84" y2="83" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FF66C4" />
          <stop offset="0.52" stopColor="#A78BFA" />
          <stop offset="1" stopColor="#55C8FF" />
        </linearGradient>
      </defs>

      {/* A string instrument silhouette crossed with a restrained sound wave. */}
      <circle cx="50" cy="50" r="43" stroke={`url(#${gradientId})`} strokeOpacity=".2" strokeWidth="1.2" />
      <path d="M48.8 17.5C51.8 12.7 58.4 10.9 64.2 14.6" stroke={`url(#${gradientId})`} strokeWidth="4.2" strokeLinecap="round" />
      <circle cx="65.2" cy="15.4" r="4.4" fill="#08080B" stroke={`url(#${gradientId})`} strokeWidth="2.6" />

      <path d="M48.5 19.2C47.7 34.5 47.8 48.1 49.1 63.5" stroke={`url(#${gradientId})`} strokeWidth="4.5" strokeLinecap="round" />
      <path d="M43.6 22.5C42.9 36.2 43.2 49.4 44.1 63" stroke={`url(#${gradientId})`} strokeOpacity=".82" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M54 21.8C54.8 35.8 54.6 49.5 54 63" stroke={`url(#${gradientId})`} strokeOpacity=".82" strokeWidth="1.5" strokeLinecap="round" />

      <path d="M40.6 29.5H56.8M40.8 38.2H57M41.1 47H57.2M41.6 55.8H57.4" stroke={`url(#${gradientId})`} strokeWidth="2.1" strokeLinecap="round" />

      <path d="M49.4 58.8C38.2 58.1 28.2 66.1 27.1 77.1C26.2 86.5 34.2 92.4 45.4 91.4C57.4 90.3 69.1 81.3 68.4 70.9C67.9 63.5 59.9 59.3 49.4 58.8Z" fill={`url(#${gradientId})`} fillOpacity=".13" stroke={`url(#${gradientId})`} strokeWidth="3.1" />
      <ellipse cx="48.2" cy="76.4" rx="7.4" ry="8.5" fill="#050507" stroke={`url(#${gradientId})`} strokeWidth="2.2" />
      <path d="M48.2 63.1V68.2M48.2 84.8V88" stroke={`url(#${gradientId})`} strokeWidth="2" strokeLinecap="round" />

      <path d="M26.8 38.5C19.5 43.9 18.4 52.9 26.8 59.5" stroke="#FF66C4" strokeWidth="2.7" strokeLinecap="round" />
      <path d="M73.2 38.5C80.5 43.9 81.6 52.9 73.2 59.5" stroke="#55C8FF" strokeWidth="2.7" strokeLinecap="round" />
      <path d="M20.5 33.3C10.8 42 10.8 54.3 20.5 64.5" stroke="#FF66C4" strokeOpacity=".48" strokeWidth="1.4" strokeLinecap="round" />
      <path d="M79.5 33.3C89.2 42 89.2 54.3 79.5 64.5" stroke="#55C8FF" strokeOpacity=".48" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

let activeSonicLogoAudio: HTMLAudioElement | null = null;

function stopSwarCraftSonicLogo(): void {
  if (!activeSonicLogoAudio) return;
  activeSonicLogoAudio.pause();
  activeSonicLogoAudio.currentTime = 0;
  activeSonicLogoAudio = null;
}

function playSwarCraftSonicLogo(): void {
  stopSwarCraftSonicLogo();
  const audio = new Audio("/swarcraft-sonic-logo.wav");
  activeSonicLogoAudio = audio;
  audio.preload = "auto";
  audio.volume = 0.72;
  audio.onended = () => {
    if (activeSonicLogoAudio === audio) activeSonicLogoAudio = null;
  };
  void audio.play().catch(() => {
    if (activeSonicLogoAudio === audio) activeSonicLogoAudio = null;
    // Browser autoplay policies can still reject playback; the visual intro remains available.
  });
}

export function SwarCraftIntro({ onComplete }: { onComplete: () => void }) {
  const [runKey, setRunKey] = useState(0);
  const [soundPlayed, setSoundPlayed] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    setLeaving(false);
    const fadeTimer = window.setTimeout(() => setLeaving(true), 3700);
    const closeTimer = window.setTimeout(onComplete, 4200);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(closeTimer);
    };
  }, [runKey, onComplete]);

  function replayWithSound(): void {
    setSoundPlayed(true);
    setRunKey((value) => value + 1);
    playSwarCraftSonicLogo();
  }

  function skipIntro(): void {
    stopSwarCraftSonicLogo();
    onComplete();
  }

  return (
    <div className={`sw-sonic-intro${leaving ? " is-leaving" : ""}`} role="dialog" aria-label="SwarCraft sonic identity">
      <div className="sw-sonic-intro-stage" key={runKey}>
        <svg className="sw-sonic-ribbons" viewBox="0 0 720 300" aria-hidden="true">
          <defs>
            <linearGradient id="sw-intro-pink" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#FF55B8" stopOpacity="0" />
              <stop offset=".52" stopColor="#FF55B8" />
              <stop offset="1" stopColor="#A78BFA" />
            </linearGradient>
            <linearGradient id="sw-intro-purple" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#FF66C4" />
              <stop offset=".5" stopColor="#A78BFA" />
              <stop offset="1" stopColor="#55C8FF" />
            </linearGradient>
            <linearGradient id="sw-intro-blue" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#A78BFA" />
              <stop offset=".55" stopColor="#55C8FF" />
              <stop offset="1" stopColor="#55C8FF" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path className="sw-intro-ribbon sw-intro-ribbon-pink" pathLength="1" d="M18 148C112 22 176 31 257 130C289 170 312 184 360 150" stroke="url(#sw-intro-pink)" />
          <path className="sw-intro-ribbon sw-intro-ribbon-purple" pathLength="1" d="M126 244C231 204 268 74 360 73C452 74 489 204 594 244" stroke="url(#sw-intro-purple)" />
          <path className="sw-intro-ribbon sw-intro-ribbon-blue" pathLength="1" d="M702 148C608 22 544 31 463 130C431 170 408 184 360 150" stroke="url(#sw-intro-blue)" />
          <path className="sw-intro-ribbon sw-intro-ribbon-thread" pathLength="1" d="M36 148C170 90 245 222 360 150C475 78 550 206 684 148" />
        </svg>

        <div className="sw-sonic-intro-emblem">
          <SwarCraftMark className="sw-sonic-intro-mark" />
        </div>
        <div className="sw-sonic-intro-wordmark">SWARCRAFT</div>
        <div className="sw-sonic-intro-tagline">INDIAN MUSIC. REIMAGINED.</div>
      </div>

      <div className="sw-sonic-intro-actions">
        <button type="button" onClick={replayWithSound}>
          <span aria-hidden="true">♫</span> {soundPlayed ? "REPLAY SONIC INTRO" : "PLAY INTRO WITH SOUND"}
        </button>
        <span>Sound is opt-in so your browser never surprises you.</span>
      </div>
      <button className="sw-sonic-intro-skip" type="button" onClick={skipIntro}>SKIP INTRO</button>
    </div>
  );
}
