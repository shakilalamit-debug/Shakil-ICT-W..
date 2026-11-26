import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  Film,
  Loader2,
  Moon,
  Music,
  Sun,
  X,
} from 'lucide-react';

interface Platform {
  id: string;
  name: string;
  color: string;
  letter: string;
  hosts: string[];
}

interface VideoFormatOption {
  id: string;
  label: string;
  sublabel: string;
  height: number;
  filterHeight: number;
  ext: string;
  mode: 'video' | 'audio';
  filesizeBytes: number | null;
  filesizeText: string | null;
}

interface VideoInfo {
  title: string;
  thumbnail: string | null;
  duration: number | null;
  durationText: string | null;
  uploader: string | null;
  platform: string;
  platformId: string;
  hasFfmpeg: boolean;
  formats: VideoFormatOption[];
}

interface DownloadJobState {
  id: string;
  formatId: string;
  qualityLabel: string;
  status: 'queued' | 'downloading' | 'merging' | 'ready' | 'error';
  progress: number;
  stage: string;
  error: string | null;
  filename: string | null;
  downloadUrl: string | null;
}

const PLATFORMS: Platform[] = [
  { id: 'youtube', name: 'YouTube', color: '#e62117', letter: 'YT', hosts: ['youtube.com', 'youtu.be'] },
  { id: 'tiktok', name: 'TikTok', color: '#111111', letter: 'TT', hosts: ['tiktok.com'] },
  { id: 'facebook', name: 'Facebook', color: '#1877f2', letter: 'f', hosts: ['facebook.com', 'fb.watch', 'fb.com'] },
  { id: 'instagram', name: 'Instagram', color: '#d62976', letter: 'IG', hosts: ['instagram.com', 'instagr.am'] },
  { id: 'twitter', name: 'Twitter / X', color: '#000000', letter: 'X', hosts: ['twitter.com', 'x.com', 't.co'] },
  { id: 'pinterest', name: 'Pinterest', color: '#e60023', letter: 'P', hosts: ['pinterest.com', 'pin.it', 'pinterest.'] },
  { id: 'snapchat', name: 'Snapchat', color: '#e6b800', letter: 'SC', hosts: ['snapchat.com'] },
];

function detectPlatformIndex(rawUrl: string): number | null {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\.|^m\.|^web\./, '');
    const idx = PLATFORMS.findIndex((platform) =>
      platform.hosts.some((h) => {
        if (h.endsWith('.')) {
          return host.startsWith(h) || host.includes('.' + h);
        }
        return host === h || host.endsWith('.' + h);
      })
    );
    return idx >= 0 ? idx : null;
  } catch {
    return null;
  }
}

function getInitialTheme(): 'light' | 'dark' {
  if (typeof window === 'undefined') return 'light';
  const saved = window.localStorage.getItem('shakil-ict-theme');
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export default function App() {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [urlInput, setUrlInput] = useState('');
  const [theme, setTheme] = useState<'light' | 'dark'>(getInitialTheme);
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [activeJob, setActiveJob] = useState<DownloadJobState | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const currentPlatform = PLATFORMS[selectedIdx];

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    window.localStorage.setItem('shakil-ict-theme', theme);
  }, [theme]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const triggerFileSave = useCallback((downloadUrl: string, filename: string | null) => {
    const anchor = document.createElement('a');
    anchor.href = downloadUrl;
    if (filename) {
      anchor.download = filename;
    }
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  }, []);

  const handleUrlChange = (nextValue: string) => {
    setUrlInput(nextValue);
    setErrorMsg(null);
    setStatusNote(null);
    const detected = detectPlatformIndex(nextValue);
    if (detected !== null && detected !== selectedIdx) {
      setSelectedIdx(detected);
    }
  };

  const handleSelectPlatform = (idx: number) => {
    setSelectedIdx(idx);
    setErrorMsg(null);
    setStatusNote(null);
  };

  const handleClearUrl = () => {
    stopPolling();
    setUrlInput('');
    setErrorMsg(null);
    setStatusNote(null);
    setVideoInfo(null);
    setActiveJob(null);
    inputRef.current?.focus();
  };

  const inspectUrl = useCallback(
    async (rawUrl: string) => {
      const trimmed = rawUrl.trim();
      if (!trimmed) {
        setErrorMsg('Please enter a video link first.');
        setVideoInfo(null);
        return;
      }

      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        setErrorMsg('Please enter a valid link (starting with https://).');
        setVideoInfo(null);
        return;
      }

      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setErrorMsg('Please enter a valid http or https video link.');
        setVideoInfo(null);
        return;
      }

      const detected = detectPlatformIndex(trimmed);
      if (detected === null) {
        setErrorMsg(
          'This link is not from a supported platform (YouTube, TikTok, Facebook, Instagram, Twitter/X, Pinterest, Snapchat).'
        );
        setVideoInfo(null);
        return;
      }

      if (detected !== selectedIdx) {
        setSelectedIdx(detected);
      }

      stopPolling();
      setActiveJob(null);
      setErrorMsg(null);
      setStatusNote(null);
      setVideoInfo(null);
      setThumbFailed(false);
      setLoadingInfo(true);

      try {
        const res = await fetch(`/api/info?url=${encodeURIComponent(trimmed)}`);
        const data = (await res.json()) as VideoInfo & { error?: string };

        if (!res.ok || !data || !Array.isArray(data.formats)) {
          throw new Error(data?.error || 'Could not retrieve download options for this link.');
        }

        setVideoInfo(data);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Something went wrong while checking the link.';
        setErrorMsg(message);
      } finally {
        setLoadingInfo(false);
      }
    },
    [selectedIdx, stopPolling]
  );

  const handlePaste = async () => {
    setErrorMsg(null);
    setStatusNote(null);
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      setErrorMsg('Paste button isn’t supported in this browser. Please paste manually.');
      return;
    }

    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        setErrorMsg('Your clipboard is empty. Copy a video link first.');
        return;
      }
      handleUrlChange(text);
      if (detectPlatformIndex(text) !== null) {
        void inspectUrl(text);
      }
    } catch {
      setErrorMsg('Please allow clipboard access, or paste the link manually.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void inspectUrl(urlInput);
  };

  const handleFormatDownload = async (format: VideoFormatOption) => {
    const trimmed = urlInput.trim();
    if (!trimmed || !videoInfo) return;

    stopPolling();
    setErrorMsg(null);
    setActiveJob({
      id: '',
      formatId: format.id,
      qualityLabel: format.label,
      status: 'queued',
      progress: 4,
      stage: `Preparing ${format.label}...`,
      error: null,
      filename: null,
      downloadUrl: null,
    });

    try {
      const res = await fetch('/api/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          filterHeight: format.filterHeight,
          mode: format.mode,
          title: videoInfo.title,
          qualityLabel: format.label,
        }),
      });

      const payload = (await res.json()) as { jobId?: string; error?: string };
      if (!res.ok || !payload.jobId) {
        throw new Error(payload.error || 'Failed to start download.');
      }

      const jobId = payload.jobId;
      let triggered = false;

      const pollOnce = async () => {
        try {
          const jobRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
          const jobData = (await jobRes.json()) as {
            id: string;
            status: DownloadJobState['status'];
            progress: number;
            stage: string;
            error: string | null;
            filename: string | null;
            downloadUrl: string | null;
          };

          if (!jobRes.ok) {
            throw new Error(jobData.error || 'Download status unavailable.');
          }

          setActiveJob({
            id: jobId,
            formatId: format.id,
            qualityLabel: format.label,
            status: jobData.status,
            progress: jobData.progress,
            stage: jobData.stage,
            error: jobData.error,
            filename: jobData.filename,
            downloadUrl: jobData.downloadUrl,
          });

          if (jobData.status === 'ready' && jobData.downloadUrl) {
            stopPolling();
            if (!triggered) {
              triggered = true;
              triggerFileSave(jobData.downloadUrl, jobData.filename);
            }
          } else if (jobData.status === 'error') {
            stopPolling();
            setErrorMsg(jobData.error || 'Failed to download this quality.');
          }
        } catch (pollErr) {
          stopPolling();
          setActiveJob(null);
          setErrorMsg(
            pollErr instanceof Error ? pollErr.message : 'Lost connection while preparing video.'
          );
        }
      };

      void pollOnce();
      pollTimerRef.current = window.setInterval(() => {
        void pollOnce();
      }, 650);
    } catch (err) {
      setActiveJob(null);
      setErrorMsg(err instanceof Error ? err.message : 'Could not prepare download.');
    }
  };

  return (
    <div className="relative min-h-screen overflow-x-hidden">
      <div className="blob b1" aria-hidden="true" />
      <div className="blob b2" aria-hidden="true" />
      <div className="blob b3" aria-hidden="true" />

      <div className="relative z-10 max-w-[1040px] mx-auto px-4 pt-8 pb-10">
        {/* Top Bar */}
        <nav className="rise flex items-center justify-between mb-8">
          <div className="font-display font-bold text-[22px] flex items-center gap-2.5">
            <i
              className="w-[34px] h-[34px] rounded-[10px] grid place-items-center text-white not-italic text-[18px]"
              style={{ background: 'linear-gradient(135deg, var(--a), var(--b))' }}
            >
              ↓
            </i>
            <span>Shakil ICT</span>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="glass-surface text-[13px] font-semibold px-3.5 py-1.5 rounded-full whitespace-nowrap">
              Free &amp; fast
            </span>
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="glass-surface w-9 h-9 rounded-full grid place-items-center cursor-pointer transition-transform active:scale-95"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </nav>

        {/* Hero */}
        <section className="rise d1 text-center mb-8">
          <h1 className="font-display font-bold text-[clamp(40px,8vw,78px)] leading-[1.08] tracking-[-1.5px] m-0 mb-3.5 text-balance">
            Download videos
            <br />
            from <span className="hero-shine">anywhere</span>
          </h1>
          <p className="max-w-[560px] mx-auto text-[18px] text-[var(--muted)]">
            Copy the link, paste it here, and save the video in seconds. Works smoothly on phones,
            tablets and computers.
          </p>
        </section>

        {/* Platform Grid */}
        <div
          className="rise d2 grid grid-cols-2 sm:grid-cols-4 gap-3 mb-[18px]"
          role="tablist"
          aria-label="Supported video platforms"
        >
          {PLATFORMS.map((platform, idx) => {
            const isSelected = idx === selectedIdx;
            return (
              <button
                key={platform.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => handleSelectPlatform(idx)}
                className={`pf-card flex flex-col items-center gap-2 py-4 px-2 rounded-[18px] font-semibold cursor-pointer ${
                  isSelected ? 'on' : ''
                }`}
              >
                <i
                  className="pf-icon font-display w-[50px] h-[50px] rounded-[16px] grid place-items-center text-white not-italic font-bold text-[20px]"
                  style={{ background: platform.color }}
                >
                  {platform.letter}
                </i>
                <span className="text-[15px] whitespace-nowrap">{platform.name}</span>
              </button>
            );
          })}

          <div
            className="pf-card flex flex-col items-center gap-2 py-4 px-2 rounded-[18px] font-semibold opacity-55 border-dashed cursor-default"
            aria-hidden="true"
          >
            <i
              className="font-display w-[50px] h-[50px] rounded-[16px] grid place-items-center text-white not-italic font-bold text-[20px]"
              style={{ background: '#8a8f98' }}
            >
              +
            </i>
            <span className="text-[15px] whitespace-nowrap">More soon</span>
          </div>
        </div>

        {/* Downloader Box */}
        <div className="rise d3 glass-surface rounded-[22px] p-6">
          <h2 className="font-display font-bold text-[24px] m-0 mb-0.5">
            {currentPlatform.name} Video Downloader
          </h2>
          <p className="m-0 mb-4 text-[var(--muted)]">
            Paste any video link below to inspect all available resolutions up to 4K / 1080p Full HD.
          </p>

          <form onSubmit={handleSubmit} className="flex gap-2.5 flex-wrap">
            <div className="relative flex-1 basis-[240px] min-w-0">
              <input
                ref={inputRef}
                type="url"
                value={urlInput}
                onChange={(e) => handleUrlChange(e.target.value)}
                placeholder={`Paste your ${currentPlatform.name} link here…`}
                autoComplete="off"
                aria-label="Video URL"
                className="w-full py-[15px] pl-4 pr-10 rounded-[14px] border border-[var(--edge)] bg-[var(--field)] text-[var(--text)] font-inherit focus:outline-none focus:ring-3 focus:ring-[#6d4aff]/40 transition-shadow"
              />
              {urlInput && (
                <button
                  type="button"
                  onClick={handleClearUrl}
                  aria-label="Clear link"
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-full text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handlePaste}
              className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 py-[15px] px-[22px] rounded-[14px] border border-[var(--edge)] bg-[var(--field)] text-[var(--text)] font-semibold cursor-pointer active:scale-[0.97] transition-transform whitespace-nowrap"
            >
              <ClipboardPaste className="w-4 h-4" />
              <span>Paste</span>
            </button>

            <button
              type="submit"
              disabled={loadingInfo}
              className="go-btn flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 py-[15px] px-[22px] rounded-[14px] border-0 font-semibold cursor-pointer active:scale-[0.97] transition-transform whitespace-nowrap"
            >
              {loadingInfo ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Fetching...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Download</span>
                </>
              )}
            </button>
          </form>

          {/* Status / Error / Format Selector */}
          {(errorMsg || statusNote || loadingInfo || videoInfo) && (
            <div className="mt-4 p-4 rounded-[16px] bg-[var(--field)] border border-[var(--edge)]">
              {loadingInfo && (
                <div className="flex items-center gap-3 text-[15px]">
                  <Loader2 className="w-5 h-5 animate-spin text-[#6d4aff] shrink-0" />
                  <span>Inspecting {currentPlatform.name} video and loading available resolutions…</span>
                </div>
              )}

              {errorMsg && !loadingInfo && (
                <div className="flex items-start gap-2.5 text-[#e11d48] dark:text-[#fb7185] text-[15px] font-medium">
                  <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {statusNote && !errorMsg && !loadingInfo && (
                <div className="text-[15px] font-medium">{statusNote}</div>
              )}

              {videoInfo && !loadingInfo && (
                <div className="space-y-4">
                  {/* Video Metadata Header */}
                  <div className="flex flex-col sm:flex-row gap-4 items-start">
                    <div className="w-full sm:w-44 aspect-video rounded-[12px] overflow-hidden shrink-0 border border-[var(--edge)] bg-gradient-to-br from-[#6d4aff]/20 to-[#ff4fa3]/20 grid place-items-center">
                      {videoInfo.thumbnail && !thumbFailed ? (
                        <img
                          src={videoInfo.thumbnail}
                          alt={videoInfo.title}
                          referrerPolicy="no-referrer"
                          onError={() => setThumbFailed(true)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Film className="w-8 h-8 text-[#6d4aff]" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-[var(--muted)] flex flex-wrap items-center gap-1.5 mb-1">
                        <span>{videoInfo.platform}</span>
                        {videoInfo.uploader && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate max-w-[240px]">{videoInfo.uploader}</span>
                          </>
                        )}
                        {videoInfo.durationText && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">{videoInfo.durationText}</span>
                          </>
                        )}
                      </div>
                      <h3 className="font-display font-bold text-[18px] leading-snug m-0 text-left line-clamp-2">
                        {videoInfo.title}
                      </h3>
                      <p className="text-[13px] text-[var(--muted)] mt-1 mb-0">
                        Choose your preferred quality below to save directly to your device:
                      </p>
                    </div>
                  </div>

                  {/* Resolution Buttons */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                    {videoInfo.formats.map((format) => {
                      const isPreparingThis =
                        activeJob?.formatId === format.id &&
                        (activeJob.status === 'queued' ||
                          activeJob.status === 'downloading' ||
                          activeJob.status === 'merging');

                      return (
                        <button
                          key={format.id}
                          type="button"
                          disabled={
                            activeJob !== null &&
                            (activeJob.status === 'queued' ||
                              activeJob.status === 'downloading' ||
                              activeJob.status === 'merging')
                          }
                          onClick={() => handleFormatDownload(format)}
                          className="group flex items-center justify-between gap-3 px-4 py-3 rounded-[12px] text-left text-white font-semibold cursor-pointer transition-transform active:scale-[0.98] disabled:opacity-65 disabled:cursor-not-allowed"
                          style={{
                            background:
                              format.mode === 'audio'
                                ? 'linear-gradient(90deg, #334155, #475569)'
                                : 'linear-gradient(90deg, var(--a), var(--b))',
                          }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {isPreparingThis ? (
                              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                            ) : format.mode === 'audio' ? (
                              <Music className="w-4 h-4 shrink-0" />
                            ) : (
                              <Download className="w-4 h-4 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="text-[14px] leading-tight truncate">
                                {format.label}
                              </div>
                              <div className="text-[11px] opacity-85 font-normal truncate">
                                {format.sublabel}
                                {format.filesizeText ? ` · ~${format.filesizeText}` : ''}
                              </div>
                            </div>
                          </div>
                          <span className="text-[11px] uppercase tracking-wide opacity-90 shrink-0">
                            {format.ext}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Download Progress */}
                  {activeJob && (
                    <div className="p-3.5 rounded-[12px] border border-[var(--edge)] bg-[var(--bg)]/60 space-y-2">
                      <div className="flex items-center justify-between gap-3 text-[14px] font-medium">
                        <div className="flex items-center gap-2 min-w-0">
                          {activeJob.status === 'ready' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                          ) : activeJob.status === 'error' ? (
                            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
                          ) : (
                            <Loader2 className="w-4 h-4 animate-spin text-[#6d4aff] shrink-0" />
                          )}
                          <span className="truncate">
                            {activeJob.qualityLabel}: {activeJob.stage}
                          </span>
                        </div>
                        <span className="tabular-nums text-[13px] text-[var(--muted)] shrink-0">
                          {activeJob.progress}%
                        </span>
                      </div>

                      <div className="h-2 w-full rounded-full overflow-hidden bg-[var(--edge)]">
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${activeJob.progress}%`,
                            background: 'linear-gradient(90deg, var(--a), var(--b))',
                          }}
                        />
                      </div>

                      {activeJob.status === 'ready' && activeJob.downloadUrl && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[13px]">
                          <span className="text-[var(--muted)]">
                            Your file download has started automatically.
                          </span>
                          <a
                            href={activeJob.downloadUrl}
                            download={activeJob.filename || undefined}
                            className="font-semibold text-[#6d4aff] dark:text-[#a78bfa] underline underline-offset-2"
                          >
                            Click here if it didn’t save
                          </a>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* How it works */}
        <h3 className="rise d4 font-display font-bold text-[28px] text-center mt-14 mb-5">
          How it works
        </h3>
        <div className="rise d4 grid gap-3.5 md:grid-cols-3">
          <div className="glass-surface rounded-[22px] p-[22px] transition-transform duration-300 hover:-translate-y-1.5">
            <div
              className="font-display w-[42px] h-[42px] rounded-full text-white grid place-items-center font-bold mb-2.5"
              style={{ background: 'linear-gradient(135deg, var(--a), var(--b))' }}
            >
              1
            </div>
            <strong className="block text-[18px] mb-0.5">Copy the link</strong>
            <span className="text-[var(--muted)] text-[15px]">
              Tap Share in the app or browser and choose Copy link.
            </span>
          </div>

          <div className="glass-surface rounded-[22px] p-[22px] transition-transform duration-300 hover:-translate-y-1.5">
            <div
              className="font-display w-[42px] h-[42px] rounded-full text-white grid place-items-center font-bold mb-2.5"
              style={{ background: 'linear-gradient(135deg, var(--a), var(--b))' }}
            >
              2
            </div>
            <strong className="block text-[18px] mb-0.5">Paste it here</strong>
            <span className="text-[var(--muted)] text-[15px]">
              Drop the link into the box above and choose your resolution.
            </span>
          </div>

          <div className="glass-surface rounded-[22px] p-[22px] transition-transform duration-300 hover:-translate-y-1.5">
            <div
              className="font-display w-[42px] h-[42px] rounded-full text-white grid place-items-center font-bold mb-2.5"
              style={{ background: 'linear-gradient(135deg, var(--a), var(--b))' }}
            >
              3
            </div>
            <strong className="block text-[18px] mb-0.5">Hit Download</strong>
            <span className="text-[var(--muted)] text-[15px]">
              Your MP4 video or MP3 audio is prepared up to 1080p / 4K right away.
            </span>
          </div>
        </div>

        {/* Features */}
        <h3 className="rise d5 font-display font-bold text-[28px] text-center mt-14 mb-5">
          Why Shakil ICT
        </h3>
        <div className="rise d5 grid gap-3.5 sm:grid-cols-2 md:grid-cols-4">
          <div className="glass-surface rounded-[22px] p-[22px] transition-transform duration-300 hover:-translate-y-1.5">
            <strong className="block text-[18px] mb-0.5">7 platforms</strong>
            <span className="text-[var(--muted)] text-[15px]">
              One site for all your favorite apps.
            </span>
          </div>
          <div className="glass-surface rounded-[22px] p-[22px] transition-transform duration-300 hover:-translate-y-1.5">
            <strong className="block text-[18px] mb-0.5">Full HD &amp; 4K</strong>
            <span className="text-[var(--muted)] text-[15px]">
              Pick 1080p, 720p, 4K, or audio-only MP3.
            </span>
          </div>
          <div className="glass-surface rounded-[22px] p-[22px] transition-transform duration-300 hover:-translate-y-1.5">
            <strong className="block text-[18px] mb-0.5">Any screen</strong>
            <span className="text-[var(--muted)] text-[15px]">Phone, tablet or desktop.</span>
          </div>
          <div className="glass-surface rounded-[22px] p-[22px] transition-transform duration-300 hover:-translate-y-1.5">
            <strong className="block text-[18px] mb-0.5">Dark mode</strong>
            <span className="text-[var(--muted)] text-[15px]">Easy on the eyes at night.</span>
          </div>
        </div>

        {/* FAQ */}
        <h3 className="rise d5 font-display font-bold text-[28px] text-center mt-14 mb-5">
          Common questions
        </h3>
        <div className="rise d5 space-y-2.5">
          <details className="glass-surface rounded-[22px] py-3.5 px-5">
            <summary className="cursor-pointer font-semibold">
              Where do I copy the link from?
            </summary>
            <p className="mt-2 mb-0 text-[var(--muted)]">
              Open the video, tap the Share button, and choose “Copy link”.
            </p>
          </details>
          <details className="glass-surface rounded-[22px] py-3.5 px-5">
            <summary className="cursor-pointer font-semibold">Where is the video saved?</summary>
            <p className="mt-2 mb-0 text-[var(--muted)]">
              The file goes directly to your device’s Downloads folder as an MP4 video or MP3 audio.
            </p>
          </details>
          <details className="glass-surface rounded-[22px] py-3.5 px-5">
            <summary className="cursor-pointer font-semibold">Can I download any video?</summary>
            <p className="mt-2 mb-0 text-[var(--muted)]">
              Please download only your own videos or public content you have permission to save, and
              respect copyright.
            </p>
          </details>
        </div>

        <footer className="text-center text-[var(--muted)] text-[14px] mt-11">
          © Shakil ICT · All rights reserved
        </footer>
      </div>
    </div>
  );
}
