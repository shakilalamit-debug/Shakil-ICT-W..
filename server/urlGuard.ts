import net from 'node:net';

export interface PlatformRule {
  id: string;
  name: string;
  hosts: string[];
}

export const SUPPORTED_PLATFORMS: PlatformRule[] = [
  {
    id: 'youtube',
    name: 'YouTube',
    hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    hosts: ['tiktok.com'],
  },
  {
    id: 'facebook',
    name: 'Facebook',
    hosts: ['facebook.com', 'fb.watch', 'fb.com'],
  },
  {
    id: 'instagram',
    name: 'Instagram',
    hosts: ['instagram.com', 'instagr.am'],
  },
  {
    id: 'twitter',
    name: 'Twitter / X',
    hosts: ['twitter.com', 'x.com', 't.co'],
  },
  {
    id: 'pinterest',
    name: 'Pinterest',
    hosts: [
      'pinterest.com',
      'pin.it',
      'pinterest.co.uk',
      'pinterest.ca',
      'pinterest.de',
      'pinterest.fr',
      'pinterest.es',
      'pinterest.it',
      'pinterest.jp',
      'pinterest.com.au',
      'pinterest.com.mx',
      'pinterest.ph',
      'pinterest.cl',
      'pinterest.se',
      'pinterest.ch',
      'pinterest.at',
      'pinterest.nz',
      'pinterest.ie',
    ],
  },
  {
    id: 'snapchat',
    name: 'Snapchat',
    hosts: ['snapchat.com'],
  },
];

function isPrivateOrBlockedIp(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal') ||
    clean === 'metadata.google.internal'
  ) {
    return true;
  }

  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some(Number.isNaN)) return true;
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
    return true; // Disallow raw IPv4 addresses altogether
  }

  if (ipVersion === 6) {
    return true; // Disallow raw IPv6 addresses altogether
  }

  return false;
}

function hostMatches(hostname: string, allowedHost: string): boolean {
  return hostname === allowedHost || hostname.endsWith('.' + allowedHost);
}

export interface ValidatedVideoUrl {
  url: string;
  platformId: string;
  platformName: string;
  hostname: string;
}

export function validateVideoUrl(rawInput: unknown): ValidatedVideoUrl {
  if (typeof rawInput !== 'string') {
    throw new Error('Please provide a video URL.');
  }

  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error('Please enter a valid video link.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Please enter a valid link starting with https:// or http://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https video links are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Links containing embedded credentials are not allowed.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname || isPrivateOrBlockedIp(hostname)) {
    throw new Error('This host is not allowed.');
  }

  for (const platform of SUPPORTED_PLATFORMS) {
    if (platform.hosts.some((allowed) => hostMatches(hostname, allowed))) {
      return {
        url: parsed.toString(),
        platformId: platform.id,
        platformName: platform.name,
        hostname,
      };
    }
  }

  throw new Error(
    'Unsupported platform link. Please paste a link from YouTube, TikTok, Facebook, Instagram, Twitter/X, Pinterest, or Snapchat.'
  );
}

export function sanitizeThumbnailUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (isPrivateOrBlockedIp(hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
