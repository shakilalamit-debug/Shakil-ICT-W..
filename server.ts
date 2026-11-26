import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateVideoUrl } from './server/urlGuard.ts';
import {
  DOWNLOAD_BASE_DIR,
  checkFfmpegAvailable,
  cleanupJobDir,
  fetchVideoInfo,
  getJob,
  resolveYtDlpBinary,
  startDownloadJob,
} from './server/ytdlp.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function buildContentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*!]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function sendPreparedFile(jobId: string, res: Response): void {
  const job = getJob(jobId);
  if (!job) {
    res.status(404).json({ error: 'Download session expired. Please try again.' });
    return;
  }

  if (job.status === 'error') {
    res.status(500).json({ error: job.error || 'Failed to prepare download.' });
    return;
  }

  if (job.status !== 'ready' || !job.filePath || !job.downloadFilename) {
    res.status(409).json({ error: 'File is still being prepared.' });
    return;
  }

  const resolvedPath = path.resolve(job.filePath);
  if (!resolvedPath.startsWith(DOWNLOAD_BASE_DIR + path.sep) || !fs.existsSync(resolvedPath)) {
    res.status(404).json({ error: 'Prepared file was not found.' });
    return;
  }

  const stat = fs.statSync(resolvedPath);
  res.setHeader('Content-Type', job.mimeType || 'application/octet-stream');
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Content-Disposition', buildContentDisposition(job.downloadFilename));
  res.setHeader('Cache-Control', 'no-store');

  const stream = fs.createReadStream(resolvedPath);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    cleanupJobDir(job.jobDir);
  };

  stream.on('error', () => {
    cleanup();
    if (!res.headersSent) {
      res.status(500).json({ error: 'Error streaming video file.' });
    } else {
      res.end();
    }
  });

  res.on('finish', cleanup);
  res.on('close', cleanup);
  stream.pipe(res);
}

async function createServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  // Warm up yt-dlp binary in background so first user request is instant
  void resolveYtDlpBinary().catch((err) => {
    console.warn('[yt-dlp] Background warmup failed:', err instanceof Error ? err.message : err);
  });

  app.get('/api/health', async (_req: Request, res: Response) => {
    const hasFfmpeg = await checkFfmpegAvailable();
    res.json({ ok: true, ffmpeg: hasFfmpeg });
  });

  const handleInfo = async (req: Request, res: Response) => {
    try {
      const validated = validateVideoUrl(req.query.url);
      const info = await fetchVideoInfo(validated);
      res.json(info);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to fetch video information.';
      res.status(400).json({ error: message });
    }
  };

  app.get('/api/info', handleInfo);
  app.get('/info', handleInfo);

  app.post('/api/prepare', async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const validated = validateVideoUrl(body.url);

      const mode = body.mode === 'audio' ? 'audio' : 'video';
      const rawHeight = Number(body.filterHeight ?? 0);
      const filterHeight =
        Number.isFinite(rawHeight) && rawHeight > 0
          ? Math.min(Math.max(Math.round(rawHeight), 144), 4320)
          : 0;

      const title = typeof body.title === 'string' ? body.title.slice(0, 140) : undefined;
      const qualityLabel =
        typeof body.qualityLabel === 'string' ? body.qualityLabel.slice(0, 40) : undefined;

      const job = await startDownloadJob({
        validated,
        filterHeight,
        mode,
        title,
        qualityLabel,
      });

      res.json({ jobId: job.id });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not start download.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/jobs/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }

    const job = getJob(jobId);
    if (!job) {
      res.status(404).json({ error: 'Download session not found or expired.' });
      return;
    }

    res.json({
      id: job.id,
      status: job.status,
      progress: job.progress,
      stage: job.stage,
      error: job.error ?? null,
      filename: job.downloadFilename ?? null,
      fileSize: job.fileSize ?? null,
      downloadUrl: job.status === 'ready' ? `/api/file/${job.id}` : null,
    });
  });

  app.get('/api/file/:jobId', (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '');
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
      res.status(400).json({ error: 'Invalid file ID.' });
      return;
    }
    sendPreparedFile(jobId, res);
  });

  const handleDirectDownload = async (req: Request, res: Response) => {
    try {
      const validated = validateVideoUrl(req.query.url);
      const mode = req.query.mode === 'audio' ? 'audio' : 'video';
      const rawHeight = Number(req.query.height ?? 0);
      const filterHeight =
        Number.isFinite(rawHeight) && rawHeight > 0
          ? Math.min(Math.max(Math.round(rawHeight), 144), 4320)
          : 0;

      const job = await startDownloadJob({
        validated,
        filterHeight,
        mode,
      });

      const started = Date.now();
      while (Date.now() - started < 180_000) {
        const current = getJob(job.id);
        if (!current) {
          res.status(410).json({ error: 'Download expired.' });
          return;
        }
        if (current.status === 'ready') {
          sendPreparedFile(job.id, res);
          return;
        }
        if (current.status === 'error') {
          res.status(500).json({ error: current.error || 'Download failed.' });
          return;
        }
        await new Promise((r) => setTimeout(r, 600));
      }

      res.status(504).json({ error: 'Download preparation timed out.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to download video.';
      res.status(400).json({ error: message });
    }
  };

  app.get('/api/download', handleDirectDownload);
  app.get('/download', handleDirectDownload);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Shakil ICT Video Downloader running on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
