"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";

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

type IntroPhase = "checking" | "gate" | "playing";

const INTRO_AUDIO = "/swarcraft-sonic-logo.wav?source=recording-b-20261224";
const INTRO_DURATION_MS = 10_200;

export function SwarCraftIntro({ onComplete }: { onComplete: () => void }) {
  const [phase, setPhase] = useState<IntroPhase>("checking");
  const [leaving, setLeaving] = useState(false);
  const [audioUnavailable, setAudioUnavailable] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fadeTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const completedRef = useRef(false);

  const clearTimers = useCallback(() => {
    if (fadeTimerRef.current !== null) window.clearTimeout(fadeTimerRef.current);
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    fadeTimerRef.current = null;
    closeTimerRef.current = null;
  }, []);

  const beginVisualIntro = useCallback(() => {
    clearTimers();
    completedRef.current = false;
    setLeaving(false);
    setPhase("playing");
    fadeTimerRef.current = window.setTimeout(() => setLeaving(true), INTRO_DURATION_MS - 700);
    closeTimerRef.current = window.setTimeout(() => {
      if (completedRef.current) return;
      completedRef.current = true;
      onComplete();
    }, INTRO_DURATION_MS);
  }, [clearTimers, onComplete]);

  useEffect(() => {
    let cancelled = false;
    const audio = new Audio(INTRO_AUDIO);
    audio.preload = "auto";
    audio.volume = 0.78;
    audioRef.current = audio;

    // Try unmuted playback immediately. If the browser blocks it, show the
    // one-step entry gate; the user's click then starts audio and animation.
    const playback = audio.play();
    playback.then(() => {
      if (cancelled) {
        audio.pause();
        return;
      }
      beginVisualIntro();
    }).catch(() => {
      if (!cancelled) setPhase("gate");
    });

    return () => {
      cancelled = true;
      clearTimers();
      audio.pause();
      audio.currentTime = 0;
      const activeAudio = audioRef.current;
      if (activeAudio && activeAudio !== audio) {
        activeAudio.pause();
        activeAudio.currentTime = 0;
      }
      audioRef.current = null;
    };
  }, [beginVisualIntro, clearTimers]);

  function enterWithSound(): void {
    const audio = new Audio(INTRO_AUDIO);
    audio.preload = "auto";
    audio.volume = 0.78;
    audioRef.current = audio;

    // Calling play() directly in this click handler gives the browser the
    // user activation required for unmuted audio.
    const playback = audio.play();
    beginVisualIntro();
    playback.catch(() => setAudioUnavailable(true));
  }

  function skipIntro(): void {
    clearTimers();
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
      audioRef.current = null;
    }
    if (!completedRef.current) {
      completedRef.current = true;
      onComplete();
    }
  }

  const isPlaying = phase === "playing";

  return (
    <div
      className={`sw-sonic-intro${phase === "gate" ? " is-gate" : ""}${isPlaying ? " is-playing" : " is-checking"}${leaving ? " is-leaving" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="SwarCraft opening animation"
    >
      {phase === "gate" && (
        <div className="sw-sonic-intro-gate">
          <div className="sw-sonic-gate-mark"><SwarCraftMark className="sw-sonic-gate-mark-svg" /></div>
          <div className="sw-sonic-gate-wordmark">SWARCRAFT</div>
          <div className="sw-sonic-gate-copy">YOUR MUSIC STUDIO IS READY</div>
          <button type="button" className="sw-sonic-enter-button" onClick={enterWithSound}>
            <span aria-hidden="true">♫</span> CLICK TO ENTER
          </button>
          <div className="sw-sonic-gate-footnote">ENTER THE SOUND. FEEL THE COLOUR.</div>
        </div>
      )}

      {phase === "checking" && (
        <div className="sw-sonic-checking">
          <SwarCraftMark className="sw-sonic-checking-mark" />
          <span>PREPARING YOUR SOUNDSTAGE</span>
        </div>
      )}

      {isPlaying && (
        <>
          <div className="sw-sonic-intro-stage">
            <svg className="sw-sonic-ribbons sw-sonic-ribbons-v2" viewBox="0 0 1200 650" aria-hidden="true">
              <defs>
                <linearGradient id="sw-v2-pink" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#FF4EB8" stopOpacity=".04" />
                  <stop offset=".34" stopColor="#FF4EB8" />
                  <stop offset=".78" stopColor="#C16BFF" />
                  <stop offset="1" stopColor="#C16BFF" stopOpacity=".14" />
                </linearGradient>
                <linearGradient id="sw-v2-purple" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#FF66C4" stopOpacity=".2" />
                  <stop offset=".48" stopColor="#A78BFA" />
                  <stop offset="1" stopColor="#55C8FF" stopOpacity=".25" />
                </linearGradient>
                <linearGradient id="sw-v2-blue" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#55C8FF" stopOpacity=".06" />
                  <stop offset=".42" stopColor="#55C8FF" />
                  <stop offset=".8" stopColor="#A78BFA" />
                  <stop offset="1" stopColor="#A78BFA" stopOpacity=".1" />
                </linearGradient>
                <linearGradient id="sw-v2-white" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#FF66C4" />
                  <stop offset=".52" stopColor="#E8D9FF" />
                  <stop offset="1" stopColor="#55C8FF" />
                </linearGradient>
                <filter id="sw-v2-ribbon-blur" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="7" />
                </filter>
              </defs>

              <g className="sw-intro-ribbon-group">
                <path className="sw-intro-ribbon sw-intro-ribbon-glow pink" pathLength="1" d="M-80 214 C110 20 264 45 398 249 C461 345 526 354 600 324" stroke="url(#sw-v2-pink)" />
                <path className="sw-intro-ribbon sw-intro-ribbon-main pink" pathLength="1" d="M-80 214 C110 20 264 45 398 249 C461 345 526 354 600 324" stroke="url(#sw-v2-pink)" />
                <path className="sw-intro-tracer pink" pathLength="1" d="M-80 214 C110 20 264 45 398 249 C461 345 526 354 600 324" stroke="url(#sw-v2-white)" />

                <path className="sw-intro-ribbon sw-intro-ribbon-glow blue" pathLength="1" d="M1280 214 C1090 20 936 45 802 249 C739 345 674 354 600 324" stroke="url(#sw-v2-blue)" />
                <path className="sw-intro-ribbon sw-intro-ribbon-main blue" pathLength="1" d="M1280 214 C1090 20 936 45 802 249 C739 345 674 354 600 324" stroke="url(#sw-v2-blue)" />
                <path className="sw-intro-tracer blue" pathLength="1" d="M1280 214 C1090 20 936 45 802 249 C739 345 674 354 600 324" stroke="url(#sw-v2-white)" />

                <path className="sw-intro-ribbon sw-intro-ribbon-glow purple" pathLength="1" d="M260 -90 C348 82 465 115 600 324 C735 533 852 568 940 740" stroke="url(#sw-v2-purple)" />
                <path className="sw-intro-ribbon sw-intro-ribbon-main purple" pathLength="1" d="M260 -90 C348 82 465 115 600 324 C735 533 852 568 940 740" stroke="url(#sw-v2-purple)" />
                <path className="sw-intro-tracer purple" pathLength="1" d="M260 -90 C348 82 465 115 600 324 C735 533 852 568 940 740" stroke="url(#sw-v2-white)" />

                <path className="sw-intro-ribbon sw-intro-ribbon-secondary" pathLength="1" d="M-70 480 C190 610 346 490 464 346 C526 270 568 276 600 324 C632 372 674 378 736 302 C854 158 1010 40 1270 170" />
                <path className="sw-intro-ribbon sw-intro-ribbon-secondary sw-intro-ribbon-secondary-two" pathLength="1" d="M-70 65 C150 180 270 190 412 340 C502 436 556 386 600 324 C644 262 698 212 788 278 C930 382 1050 414 1270 540" />
              </g>

              <g className="sw-intro-particles" fill="url(#sw-v2-white)">
                <circle r="3.5" cx="90" cy="180"><animateMotion dur="4.2s" begin=".3s" fill="freeze" path="M0 0 C140 -70 270 -20 510 144" /></circle>
                <circle r="2.4" cx="1110" cy="430"><animateMotion dur="4.6s" begin=".5s" fill="freeze" path="M0 0 C-150 60 -280 -20 -500 -120" /></circle>
                <circle r="2.8" cx="270" cy="590"><animateMotion dur="4.1s" begin=".8s" fill="freeze" path="M0 0 C120 -120 190 -190 330 -260" /></circle>
                <circle r="2" cx="930" cy="60"><animateMotion dur="4.4s" begin=".6s" fill="freeze" path="M0 0 C-100 120 -180 190 -330 260" /></circle>
              </g>
            </svg>

            <div className="sw-sonic-intro-energy-ring" aria-hidden="true"><i /><i /><i /></div>
            <div className="sw-sonic-intro-emblem">
              <SwarCraftMark className="sw-sonic-intro-mark" />
            </div>
            <div className="sw-sonic-intro-wordmark">SWARCRAFT</div>
            <div className="sw-sonic-intro-tagline">INDIAN MUSIC. REIMAGINED.</div>
            <div className="sw-sonic-intro-caption">A NEW SOUNDSTAGE IS COMING TO LIFE</div>
          </div>
          <button className="sw-sonic-intro-skip" type="button" onClick={skipIntro}>SKIP INTRO</button>
          {audioUnavailable && <div className="sw-sonic-audio-warning">Audio could not start. Check your browser's sound permissions.</div>}
        </>
      )}
    </div>
  );
}
