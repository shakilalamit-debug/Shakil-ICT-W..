import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sanitizeThumbnailUrl, type ValidatedVideoUrl } from './urlGuard.ts';

const execFileAsync = promisify(execFile);

const BIN_DIR = path.resolve(process.cwd(), '.bin');
export const DOWNLOAD_BASE_DIR = path.join(os.tmpdir(), 'shakil-ict-downloads');

export interface VideoFormatOption {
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

export interface VideoInfoResponse {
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

export interface DownloadJob {
  id: string;
  url: string;
  platformId: string;
  title: string;
  qualityLabel: string;
  mode: 'video' | 'audio';
  status: 'queued' | 'downloading' | 'merging' | 'ready' | 'error';
  progress: number;
  stage: string;
  error?: string;
  jobDir: string;
  filePath?: string;
  downloadFilename?: string;
  mimeType?: string;
  fileSize?: number;
  createdAt: number;
  expiresAt: number;
}

const jobs = new Map<string, DownloadJob>();
let resolvedYtDlpPromise: Promise<string> | null = null;
let cachedFfmpegAvailable: boolean | null = null;

function ensureDirSync(dir: string): void {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

ensureDirSync(DOWNLOAD_BASE_DIR);

// Periodically clean up expired download jobs and temp directories
setInterval(() => {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (now > job.expiresAt) {
      cleanupJobDir(job.jobDir);
      jobs.delete(id);
    }
  }
}, 60_000).unref();

export function cleanupJobDir(jobDir: string): void {
  try {
    const resolved = path.resolve(jobDir);
    if (resolved.startsWith(DOWNLOAD_BASE_DIR + path.sep) && fs.existsSync(resolved)) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}

export async function checkFfmpegAvailable(): Promise<boolean> {
  if (cachedFfmpegAvailable !== null) {
    return cachedFfmpegAvailable;
  }
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

function getPlatformBinaryInfo(): { filename: string; downloadUrl: string } {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'win32') {
    return {
      filename: 'yt-dlp.exe',
      downloadUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
    };
  }
  if (platform === 'darwin') {
    return {
      filename: 'yt-dlp_macos',
      downloadUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos',
    };
  }
  if (arch === 'arm64') {
    return {
      filename: 'yt-dlp_linux_aarch64',
      downloadUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux_aarch64',
    };
  }
  return {
    filename: 'yt-dlp_linux',
    downloadUrl: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
  };
}

async function downloadFileFollowingRedirects(url: string, destPath: string): Promise<void> {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download yt-dlp binary (HTTP ${response.status})`);
  }
  const arrayBuffer = await response.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(arrayBuffer));
  if (process.platform !== 'win32') {
    fs.chmodSync(destPath, 0o755);
  }
}

export async function resolveYtDlpBinary(): Promise<string> {
  if (resolvedYtDlpPromise) {
    return resolvedYtDlpPromise;
  }

  resolvedYtDlpPromise = (async () => {
    // 1. Check explicit environment override
    const envBin = process.env.YTDLP_PATH?.trim();
    if (envBin && fs.existsSync(envBin)) {
      return envBin;
    }

    // 2. Check system PATH
    try {
      await execFileAsync('yt-dlp', ['--version'], { timeout: 5000 });
      return 'yt-dlp';
    } catch {
      // Not in system PATH
    }

    // 3. Check local .bin directory
    ensureDirSync(BIN_DIR);
    const { filename, downloadUrl } = getPlatformBinaryInfo();
    const localBinPath = path.join(BIN_DIR, filename);

    if (fs.existsSync(localBinPath)) {
      try {
        await execFileAsync(localBinPath, ['--version'], { timeout: 5000 });
        return localBinPath;
      } catch {
        // Re-download if corrupted
        fs.rmSync(localBinPath, { force: true });
      }
    }

    // 4. Download latest official yt-dlp release automatically
    const tmpBinPath = `${localBinPath}.downloading`;
    await downloadFileFollowingRedirects(downloadUrl, tmpBinPath);
    fs.renameSync(tmpBinPath, localBinPath);
    await execFileAsync(localBinPath, ['--version'], { timeout: 10000 });
    return localBinPath;
  })().catch((err) => {
    resolvedYtDlpPromise = null;
    throw err;
  });

  return resolvedYtDlpPromise;
}

let cachedCookiesPath: string | null | undefined = undefined;

function resolveCookiesFile(): string | null {
  if (cachedCookiesPath !== undefined) {
    return cachedCookiesPath;
  }

  const explicitPath = process.env.YTDLP_COOKIES_PATH?.trim();
  if (explicitPath && fs.existsSync(explicitPath)) {
    cachedCookiesPath = explicitPath;
    return cachedCookiesPath;
  }

  const localCookies = path.resolve(process.cwd(), 'cookies.txt');
  if (fs.existsSync(localCookies)) {
    cachedCookiesPath = localCookies;
    return cachedCookiesPath;
  }

  const base64Cookies = process.env.YTDLP_COOKIES_BASE64?.trim();
  if (base64Cookies) {
    try {
      const target = path.join(DOWNLOAD_BASE_DIR, '.cookies.txt');
      fs.writeFileSync(target, Buffer.from(base64Cookies, 'base64'), { mode: 0o600 });
      cachedCookiesPath = target;
      return cachedCookiesPath;
    } catch {
      cachedCookiesPath = null;
      return null;
    }
  }

  cachedCookiesPath = null;
  return null;
}

function buildCommonYtDlpArgs(): string[] {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--geo-bypass',
    '--js-runtimes',
    `node:${process.execPath}`,
    '--socket-timeout',
    '25',
    '--retries',
    '3',
    '--fragment-retries',
    '3',
  ];
  const cookiesFile = resolveCookiesFile();
  if (cookiesFile) {
    args.push('--cookies', cookiesFile);
  }
  return args;
}

function formatDuration(seconds: unknown): string | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes: number | null): string | null {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

function qualityBadgeText(tierHeight: number): string {
  if (tierHeight >= 2160) return '4K UHD';
  if (tierHeight >= 1440) return '2K QHD';
  if (tierHeight >= 1080) return 'Full HD';
  if (tierHeight >= 720) return 'HD';
  if (tierHeight >= 480) return 'SD';
  return 'Standard';
}

function normalizeResolutionTier(width: number, height: number): number {
  const shortSide = width > 0 && height > 0 ? Math.min(width, height) : height;
  const standardTiers = [4320, 2160, 1440, 1080, 720, 540, 480, 360, 240, 144];
  for (const tier of standardTiers) {
    if (Math.abs(shortSide - tier) <= 24) {
      return tier;
    }
  }
  return shortSide;
}

interface RawYtDlpFormat {
  format_id?: string;
  ext?: string;
  vcodec?: string;
  acodec?: string;
  width?: number;
  height?: number;
  filesize?: number;
  filesize_approx?: number;
  tbr?: number;
}

interface RawYtDlpInfo {
  title?: string;
  thumbnail?: string;
  thumbnails?: Array<{ url?: string; preference?: number }>;
  duration?: number;
  uploader?: string;
  channel?: string;
  creator?: string;
  formats?: RawYtDlpFormat[];
  width?: number;
  height?: number;
}

function runYtDlpJson(ytDlpBin: string, args: string[]): Promise<RawYtDlpInfo> {
  return new Promise((resolve, reject) => {
    const child = spawn(ytDlpBin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Video inspection timed out. Please try again.'));
    }, 35_000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const cleanErr = stderr
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .pop();
        reject(new Error(cleanErr || `Failed to read video information (code ${code}).`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout) as RawYtDlpInfo;
        resolve(parsed);
      } catch {
        reject(new Error('Received unreadable metadata from video source.'));
      }
    });
  });
}

function friendlyExtractorError(rawMessage: string, platformName: string): string {
  const lower = rawMessage.toLowerCase();
  if (lower.includes('not a bot') || lower.includes('confirm you’re not a bot') || lower.includes("confirm you're not a bot")) {
    return `${platformName} requested bot verification from this cloud server IP. Running the app locally works directly, or configure YTDLP_COOKIES_BASE64 for cloud servers.`;
  }
  if (lower.includes('private') || lower.includes('login') || lower.includes('sign in')) {
    return `This ${platformName} video is private or requires sign-in, so it cannot be downloaded publicly.`;
  }
  if (lower.includes('unavailable') || lower.includes('not available') || lower.includes('404')) {
    return 'This video is unavailable or has been removed.';
  }
  if (lower.includes('unsupported url')) {
    return `Could not find a downloadable video at this ${platformName} link. Make sure it points to a specific video post.`;
  }
  return rawMessage.replace(/^ERROR:\s*/i, '').slice(0, 220);
}

export async function fetchVideoInfo(validated: ValidatedVideoUrl): Promise<VideoInfoResponse> {
  const ytDlpBin = await resolveYtDlpBinary();
  const hasFfmpeg = await checkFfmpegAvailable();

  const baseArgs = [
    ...buildCommonYtDlpArgs(),
    '--dump-single-json',
    '--skip-download',
  ];

  let info: RawYtDlpInfo;
  try {
    info = await runYtDlpJson(ytDlpBin, [...baseArgs, '--', validated.url]);
  } catch (err) {
    // Retry YouTube with alternate player clients if the default client gets blocked
    if (validated.platformId === 'youtube') {
      try {
        info = await runYtDlpJson(ytDlpBin, [
          ...baseArgs,
          '--extractor-args',
          'youtube:player_client=android_vr,ios,web',
          '--',
          validated.url,
        ]);
      } catch (retryErr) {
        const msg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        throw new Error(friendlyExtractorError(msg, validated.platformName));
      }
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(friendlyExtractorError(msg, validated.platformName));
    }
  }

  const rawFormats = Array.isArray(info.formats) ? info.formats : [];
  const durationSec = typeof info.duration === 'number' && info.duration > 0 ? info.duration : null;

  // Estimate best audio size for combined DASH streams
  let bestAudioBytes: number | null = null;
  for (const f of rawFormats) {
    if (f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none')) {
      const size = f.filesize ?? f.filesize_approx ?? (f.tbr && durationSec ? (f.tbr * 1000 * durationSec) / 8 : null);
      if (size && (!bestAudioBytes || size > bestAudioBytes)) {
        bestAudioBytes = size;
      }
    }
  }

  // Group video streams by human-readable resolution tier (1080p, 720p, etc.)
  const tierMap = new Map<
    number,
    {
      tier: number;
      filterHeight: number;
      filesizeBytes: number | null;
      isVertical: boolean;
    }
  >();

  for (const f of rawFormats) {
    const hasVideo = f.vcodec ? f.vcodec !== 'none' : Boolean(f.height && f.height > 0);
    if (!hasVideo) continue;

    const hasAudio = Boolean(f.acodec && f.acodec !== 'none');
    if (!hasFfmpeg && !hasAudio) continue;

    const rawHeight = typeof f.height === 'number' && f.height > 0 ? f.height : 0;
    const rawWidth = typeof f.width === 'number' && f.width > 0 ? f.width : 0;
    if (rawHeight <= 0) continue;

    const tier = normalizeResolutionTier(rawWidth, rawHeight);
    if (tier < 144) continue;

    const rawSize =
      f.filesize ??
      f.filesize_approx ??
      (f.tbr && durationSec ? (f.tbr * 1000 * durationSec) / 8 : null);
    const totalEstimatedBytes =
      rawSize !== null
        ? Math.round(rawSize + (!hasAudio && bestAudioBytes ? bestAudioBytes : 0))
        : null;

    const existing = tierMap.get(tier);
    if (
      !existing ||
      rawHeight > existing.filterHeight ||
      (totalEstimatedBytes !== null &&
        (existing.filesizeBytes === null || totalEstimatedBytes > existing.filesizeBytes))
    ) {
      tierMap.set(tier, {
        tier,
        filterHeight: rawHeight,
        filesizeBytes: totalEstimatedBytes,
        isVertical: rawWidth > 0 && rawHeight > rawWidth,
      });
    }
  }

  const sortedTiers = Array.from(tierMap.values()).sort((a, b) => b.tier - a.tier);

  const formats: VideoFormatOption[] = sortedTiers.map((entry) => ({
    id: `video-${entry.filterHeight}`,
    label: `${entry.tier}p ${qualityBadgeText(entry.tier)}`,
    sublabel: entry.isVertical ? 'Vertical MP4' : 'MP4 Video',
    height: entry.tier,
    filterHeight: entry.filterHeight,
    ext: 'mp4',
    mode: 'video',
    filesizeBytes: entry.filesizeBytes,
    filesizeText: formatBytes(entry.filesizeBytes),
  }));

  if (formats.length === 0) {
    const fallbackTier =
      typeof info.height === 'number' && info.height > 0
        ? normalizeResolutionTier(info.width ?? 0, info.height)
        : 0;
    formats.push({
      id: 'video-best',
      label: fallbackTier > 0 ? `${fallbackTier}p Best Quality` : 'Best Quality (MP4)',
      sublabel: 'MP4 Video',
      height: fallbackTier,
      filterHeight: 0,
      ext: 'mp4',
      mode: 'video',
      filesizeBytes: null,
      filesizeText: null,
    });
  }

  formats.push({
    id: 'audio-mp3',
    label: hasFfmpeg ? 'Audio Only (MP3)' : 'Audio Only (M4A)',
    sublabel: hasFfmpeg ? 'High-quality MP3' : 'Original audio',
    height: 0,
    filterHeight: 0,
    ext: hasFfmpeg ? 'mp3' : 'm4a',
    mode: 'audio',
    filesizeBytes: bestAudioBytes ? Math.round(bestAudioBytes) : null,
    filesizeText: formatBytes(bestAudioBytes),
  });

  const thumbCandidate =
    info.thumbnail ||
    (Array.isArray(info.thumbnails) && info.thumbnails.length > 0
      ? info.thumbnails[info.thumbnails.length - 1]?.url
      : undefined);

  return {
    title: (info.title || 'Untitled Video').trim(),
    thumbnail: sanitizeThumbnailUrl(thumbCandidate),
    duration: durationSec,
    durationText: formatDuration(durationSec),
    uploader: (info.uploader || info.channel || info.creator || '').trim() || null,
    platform: validated.platformName,
    platformId: validated.platformId,
    hasFfmpeg,
    formats,
  };
}

function sanitizeDownloadFilename(title: string, qualityLabel: string, ext: string): string {
  const cleanTitle = title
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const safeBase = cleanTitle || 'shakil-ict-video';
  const cleanTag = qualityLabel.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const cleanExt = ext.replace(/[^a-zA-Z0-9]/g, '') || 'mp4';
  return `${safeBase}_${cleanTag || 'HD'}.${cleanExt}`;
}

export function getJob(jobId: string): DownloadJob | undefined {
  return jobs.get(jobId);
}

export async function startDownloadJob(options: {
  validated: ValidatedVideoUrl;
  filterHeight: number;
  mode: 'video' | 'audio';
  title?: string;
  qualityLabel?: string;
}): Promise<DownloadJob> {
  const ytDlpBin = await resolveYtDlpBinary();
  const hasFfmpeg = await checkFfmpegAvailable();

  const jobId = crypto.randomUUID();
  const jobDir = path.join(DOWNLOAD_BASE_DIR, jobId);
  ensureDirSync(jobDir);

  const label =
    options.qualityLabel ||
    (options.mode === 'audio'
      ? 'Audio'
      : options.filterHeight > 0
        ? `${options.filterHeight}p`
        : 'Best');

  const job: DownloadJob = {
    id: jobId,
    url: options.validated.url,
    platformId: options.validated.platformId,
    title: options.title?.trim() || 'Shakil ICT Video',
    qualityLabel: label,
    mode: options.mode,
    status: 'downloading',
    progress: 0,
    stage: 'Connecting to media server...',
    jobDir,
    createdAt: Date.now(),
    expiresAt: Date.now() + 15 * 60_000,
  };

  jobs.set(jobId, job);

  const outputTemplate = path.join(jobDir, 'media.%(ext)s');
  const args: string[] = [
    ...buildCommonYtDlpArgs(),
    '--newline',
    '--concurrent-fragments',
    '4',
    '-o',
    outputTemplate,
  ];

  if (options.mode === 'audio') {
    if (hasFfmpeg) {
      args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else {
      args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best');
    }
  } else if (hasFfmpeg) {
    if (options.filterHeight > 0) {
      const h = Math.min(Math.max(Math.round(options.filterHeight), 144), 4320);
      args.push(
        '-f',
        `bestvideo[height<=${h}][vcodec^=avc1]+bestaudio[acodec^=mp4a]/bestvideo[height<=${h}]+bestaudio/best[height<=${h}]/best`,
        '--merge-output-format',
        'mp4'
      );
    } else {
      args.push(
        '-f',
        'bestvideo[vcodec^=avc1]+bestaudio[acodec^=mp4a]/bestvideo+bestaudio/best',
        '--merge-output-format',
        'mp4'
      );
    }
  } else {
    if (options.filterHeight > 0) {
      const h = Math.min(Math.max(Math.round(options.filterHeight), 144), 4320);
      args.push('-f', `best[height<=${h}][ext=mp4]/best[height<=${h}]/best`);
    } else {
      args.push('-f', 'best[ext=mp4]/best');
    }
  }

  args.push('--', options.validated.url);

  void runDownloadProcess(ytDlpBin, args, job);

  return job;
}

async function runDownloadProcess(
  ytDlpBin: string,
  args: string[],
  job: DownloadJob
): Promise<void> {
  const execute = (cmdArgs: string[]) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(ytDlpBin, cmdArgs, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stderr = '';

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;

        const pctMatch = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%/i);
        if (pctMatch) {
          const pct = Math.min(99, Math.max(1, Math.round(Number(pctMatch[1]))));
          job.status = 'downloading';
          job.progress = pct;
          job.stage = `Downloading media... ${pct}%`;
          return;
        }

        if (trimmed.includes('[Merger]') || trimmed.includes('[Fixup')) {
          job.status = 'merging';
          job.progress = 96;
          job.stage = 'Merging video & audio into MP4...';
          return;
        }

        if (trimmed.includes('[ExtractAudio]')) {
          job.status = 'merging';
          job.progress = 96;
          job.stage = 'Converting audio to MP3...';
        }
      };

      let stdoutBuf = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';
        for (const l of lines) handleLine(l);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        for (const l of text.split(/\r?\n/)) handleLine(l);
      });

      child.on('error', (err) => reject(err));
      child.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          const lastErr = stderr
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .pop();
          reject(new Error(lastErr || `Download exited with code ${code}`));
        }
      });
    });

  try {
    try {
      await execute(args);
    } catch (firstErr) {
      if (job.platformId === 'youtube') {
        const idx = args.indexOf('--');
        const retryArgs = [
          ...args.slice(0, idx),
          '--extractor-args',
          'youtube:player_client=android_vr,ios,web',
          ...args.slice(idx),
        ];
        await execute(retryArgs);
      } else {
        throw firstErr;
      }
    }

    const files = fs
      .readdirSync(job.jobDir)
      .filter((f) => !f.endsWith('.part') && !f.endsWith('.ytdl'));

    if (files.length === 0) {
      throw new Error('No output file was produced by the downloader.');
    }

    const pickedFile = files[0];
    const resolvedFilePath = path.resolve(job.jobDir, pickedFile);
    if (!resolvedFilePath.startsWith(DOWNLOAD_BASE_DIR + path.sep)) {
      throw new Error('Invalid output file path.');
    }

    const stats = fs.statSync(resolvedFilePath);
    const ext = path.extname(pickedFile).replace('.', '').toLowerCase() || 'mp4';

    job.filePath = resolvedFilePath;
    job.fileSize = stats.size;
    job.mimeType =
      ext === 'mp3' ? 'audio/mpeg' : ext === 'm4a' ? 'audio/mp4' : 'video/mp4';
    job.downloadFilename = sanitizeDownloadFilename(job.title, job.qualityLabel, ext);
    job.progress = 100;
    job.status = 'ready';
    job.stage = 'Ready to save!';
    job.expiresAt = Date.now() + 10 * 60_000;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    job.status = 'error';
    job.error = friendlyExtractorError(rawMsg, 'video');
    job.stage = 'Download failed';
    cleanupJobDir(job.jobDir);
  }
}
