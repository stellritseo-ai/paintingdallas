// Edge-safe security configuration shared between middleware and API routes.
// Do NOT import Node.js-only modules (fs, crypto, nodemailer, etc.) in this file.

// Strict country allowlist: ONLY United States (US) and Nepal (NP) are permitted.
export const DEFAULT_ALLOWED_COUNTRIES = ['US', 'NP'] as const;

export function getAllowedCountries(): Set<string> {
  const configured = process.env.ALLOWED_COUNTRIES;
  if (configured && configured.trim().length > 0) {
    return new Set(
      configured
        .split(',')
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{2}$/.test(c))
    );
  }
  return new Set(DEFAULT_ALLOWED_COUNTRIES);
}

/**
 * Extracts the 2-letter ISO 3166-1 alpha-2 country code from standard
 * edge/CDN geo headers (Vercel, Cloudflare, AWS CloudFront, generic proxies).
 */
export function getRequestCountry(headers: Headers): string | null {
  const candidates = [
    headers.get('x-vercel-ip-country'),
    headers.get('cf-ipcountry'),
    headers.get('cloudfront-viewer-country'),
    headers.get('x-country-code'),
    headers.get('x-geo-country'),
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const normalized = raw.trim().toUpperCase();
    // Ignore Cloudflare unknown/Tor placeholders ('XX', 'T1')
    if (/^[A-Z]{2}$/.test(normalized) && normalized !== 'XX' && normalized !== 'T1') {
      return normalized;
    }
  }

  return null;
}

/**
 * Returns true if the request should be blocked based on the country allowlist.
 * - Any detected country NOT in ALLOWED_COUNTRIES (US, NP) is ALWAYS blocked.
 * - On Vercel production (`VERCEL=1`), missing/unknown country headers on API routes
 *   are also blocked so requests cannot bypass geo filtering.
 */
export function isBlockedCountry(
  country: string | null,
  options?: { strictMissingInProd?: boolean }
): boolean {
  if (!country) {
    if (options?.strictMissingInProd && process.env.VERCEL === '1') {
      return true;
    }
    return false;
  }
  return !getAllowedCountries().has(country.trim().toUpperCase());
}

/**
 * Extracts the best-effort client IP address from proxy headers.
 */
export function getClientIp(headers: Headers): string {
  const cfIp = headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();

  const vercelRealIp = headers.get('x-real-ip');
  if (vercelRealIp) return vercelRealIp.trim();

  const forwardedFor = headers.get('x-forwarded-for');
  if (forwardedFor) {
    const first = forwardedFor.split(',')[0]?.trim();
    if (first) return first;
  }

  return 'unknown';
}

// Legitimate search engines and link-preview bots allowed ONLY for GET/HEAD page crawls
const ALLOWED_SEARCH_BOT_PATTERNS = [
  'googlebot',
  'google-inspectiontool',
  'adsbot-google',
  'mediapartners-google',
  'apis-google',
  'bingbot',
  'bingpreview',
  'applebot',
  'duckduckbot',
  'facebookexternalhit',
  'facebot',
  'twitterbot',
  'linkedinbot',
  'whatsapp',
  'slackbot',
  'pinterestbot',
  'discordbot',
];

// Unwanted crawlers, spam bots, aggressive SEO scrapers, AI scrapers,
// headless automation frameworks, and security scanners.
export const BLOCKED_BOT_PATTERNS = [
  // Chinese & regional spam/scraping crawlers
  'baiduspider',
  'bytespider',
  'sogou',
  'yisouspider',
  '360spider',
  'haosouspider',
  'petalbot',
  'shenmaspider',
  'youdaobot',
  'toutiaospider',
  'qwantify',
  'yandexbot',
  'yandex',
  'mail.ru_bot',
  'seznambot',

  // Aggressive SEO & scraping bots
  'ahrefsbot',
  'semrushbot',
  'mj12bot',
  'dotbot',
  'blexbot',
  'dataforseobot',
  'barkrowler',
  'seekport',
  'megaindex',
  'rogerbot',
  'screaming frog',
  'serpstatbot',
  'siteauditbot',
  'zoominfobot',
  'censysinspect',
  'netcraftsurveyagent',
  'babbar',
  'seokicks',
  'linkpadbot',
  'exabot',
  'turnitin',
  'ia_archiver',
  'spbot',
  'petalbot',
  'sogou',
  'coccocbot',
  'blekkobot',
  'archive.org_bot',

  // AI training & data harvesting crawlers
  'gptbot',
  'chatgpt-user',
  'oai-searchbot',
  'ccbot',
  'claudebot',
  'claude-web',
  'anthropic-ai',
  'cohere-ai',
  'omgili',
  'omgilibot',
  'diffbot',
  'perplexitybot',
  'amazonbot',
  'meta-externalagent',
  'meta-externalfetcher',
  'timpibot',
  'velenpublicwebcrawler',
  'webzio-extended',
  'imagesiftbot',
  'friendlycrawler',
  'icc-crawler',
  'ai2bot',
  'pangubot',
  'kangaroo bot',
  'deepseekbot',

  // Automated HTTP libraries, headless browsers & vulnerability scanners
  'scrapy',
  'python-requests',
  'python-urllib',
  'python-httpx',
  'aiohttp',
  'pycurl',
  'mechanize',
  'beautifulsoup',
  'go-http-client',
  'fasthttp',
  'colly',
  'curl/',
  'wget/',
  'libwww-perl',
  'lwp-trivial',
  'java/',
  'apache-httpclient',
  'okhttp',
  'axios/',
  'node-fetch',
  'got/',
  'superagent',
  'undici',
  'guzzlehttp',
  'php/',
  'ruby',
  'postmanruntime',
  'insomnia',
  'httpie',
  'headlesschrome',
  'headless',
  'phantomjs',
  'slimerjs',
  'puppeteer',
  'playwright',
  'selenium',
  'webdriver',
  'chromedriver',
  'geckodriver',
  'cypress',
  'electron',
  'gsa-crawler',
  'sqlmap',
  'nikto',
  'nmap',
  'masscan',
  'zgrab',
  'nuclei',
  'wpscan',
  'dirbuster',
  'gobuster',
  'ffuf',
  'acunetix',
  'nessus',
  'openvas',
  'havij',
  'w3af',
  'zmeu',
  'morfeus',
  'cfnetwork',
];

export function isAllowedSearchBot(userAgent: string): boolean {
  const ua = userAgent.toLowerCase();
  return ALLOWED_SEARCH_BOT_PATTERNS.some((pattern) => ua.includes(pattern));
}

/**
 * Checks whether a User-Agent belongs to an unwanted bot or automated client.
 * On API routes (`strictApiMode = true`), search engine crawlers, empty/short
 * User-Agents, and non-browser User-Agents are also rejected.
 */
export function isBlockedBotUserAgent(
  userAgent: string | null,
  strictApiMode = false
): boolean {
  const ua = (userAgent || '').trim();

  if (strictApiMode) {
    if (!ua || ua.length < 20) return true;
    const lower = ua.toLowerCase();
    // Real web browsers always identify with Mozilla/5.0 (or Opera/Edge/Safari/Firefox/Chrome)
    if (!lower.includes('mozilla/5.0')) return true;
    // Search bots and generic "bot/crawler/spider" strings must never hit form APIs
    if (
      isAllowedSearchBot(lower) ||
      /\b(bot|crawler|spider|scraper|headless|httpclient|fetch|curl|wget|python|node|go-http)\b/i.test(
        lower
      )
    ) {
      return true;
    }
    return BLOCKED_BOT_PATTERNS.some((pattern) => lower.includes(pattern));
  }

  // On normal GET pages, allow verified good search engines first
  if (!ua) return true;
  const lower = ua.toLowerCase();
  if (isAllowedSearchBot(lower)) return false;

  return BLOCKED_BOT_PATTERNS.some((pattern) => lower.includes(pattern));
}

/**
 * Validates that an API request comes from the same site/origin.
 */
export function isValidSameOriginRequest(headers: Headers): boolean {
  // Fetch Metadata check: reject cross-site browser requests immediately
  const secFetchSite = headers.get('sec-fetch-site')?.toLowerCase();
  if (secFetchSite && !['same-origin', 'same-site', 'none'].includes(secFetchSite)) {
    return false;
  }

  const host = (headers.get('x-forwarded-host') || headers.get('host') || '')
    .split(':')[0]
    .toLowerCase();
  const origin = headers.get('origin');
  const referer = headers.get('referer');

  const sourceUrl = origin || referer;
  if (!sourceUrl) {
    // Direct programmatic requests without Origin or Referer are rejected
    return false;
  }

  try {
    const parsed = new URL(sourceUrl);
    const sourceHost = parsed.hostname.toLowerCase();

    if (sourceHost === host) return true;
    if (
      sourceHost === 'paintingdallas.com' ||
      sourceHost === 'www.paintingdallas.com' ||
      sourceHost === 'localhost' ||
      sourceHost === '127.0.0.1' ||
      sourceHost.endsWith('.vercel.app')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
