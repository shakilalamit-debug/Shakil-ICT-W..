# Shakil ICT – Video Downloader

Full-stack video downloader supporting **YouTube, TikTok, Facebook, Instagram, Twitter/X, Pinterest, and Snapchat** with selectable resolutions up to **4K / 1080p Full HD** and **MP3 audio**.

## Quick Start (Local)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. The server automatically downloads the latest `yt-dlp` binary into `.bin/` on first run if it is not already installed on your system.

> For 1080p / 4K video+audio merging and MP3 conversion, `ffmpeg` should be installed on your system (`sudo apt install ffmpeg` on Ubuntu/Debian, `brew install ffmpeg` on macOS, or `winget install Gyan.FFmpeg` on Windows).

## Production Build

```bash
npm run build
NODE_ENV=production npm start
```

## Deploy to Render / Railway / Fly.io (with Docker)

This repository includes a `Dockerfile` with Node.js 22 and `ffmpeg` pre-installed so you can push to GitHub and deploy with zero manual setup.

> **Note for cloud hosting:** Some platforms (like YouTube) may ask datacenter IPs for bot verification. When running locally it works immediately; on cloud hosts you can optionally set `YTDLP_COOKIES_BASE64` (a base64-encoded Netscape `cookies.txt`) in your host's environment variables.

