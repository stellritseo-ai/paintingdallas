import crypto from 'crypto';
import type { FormLeadPayload } from './email';

// ── Configuration ────────────────────────────────────────────────────────────
export const FORM_GUARD_COOKIE_NAME = '__pd_form_guard';

const POW_DIFFICULTY = 3; // 3 leading hex zeros (~4,096 SHA-256 iterations; ~20-60ms in browser)
const MIN_SUBMIT_DELAY_MS = 3000; // Humans cannot read, solve math, fill, and submit in < 3s
const MAX_TOKEN_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours
const RATE_LIMIT_SHORT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_SHORT_MAX_IP = 3;
const RATE_LIMIT_SHORT_MAX_EMAIL = 2;
const RATE_LIMIT_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours
const RATE_LIMIT_DAILY_MAX_IP = 8;
const FAILED_CAPTCHA_MAX_IP = 6; // Max failed CAPTCHA attempts per 15 min per IP

// In-memory replay & rate-limit stores (per serverless instance)
const usedNonces = new Map<string, number>();
const ipSubmissions = new Map<string, number[]>();
const emailSubmissions = new Map<string, number[]>();
const ipFailedCaptcha = new Map<string, number[]>();

function getSigningKey(): Buffer {
  const rawSecret =
    process.env.FORM_TOKEN_SECRET ||
    process.env.ZOHO_PASS ||
    'painting-dallas-form-guard-default-key-v2';
  return crypto.createHash('sha256').update(rawSecret).digest();
}

function shortHash(value: string): string {
  return crypto
    .createHash('sha256')
    .update((value || '').trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
}

function hashMathAnswer(nonce: string, answer: string): string {
  return crypto
    .createHmac('sha256', getSigningKey())
    .update(`math:${nonce}:${answer.trim()}`)
    .digest('hex')
    .slice(0, 24);
}

// ── Vector-Path SVG Math CAPTCHA Generator (Zero <text> nodes in DOM/SVG) ────

const GLYPH_PATHS: Record<string, string> = {
  '0': 'M 10 3 C 15.5 3 17 8 17 14 C 17 20 15.5 25 10 25 C 4.5 25 3 20 3 14 C 3 8 4.5 3 10 3 Z',
  '1': 'M 6 7.5 L 10.5 3 L 10.5 25 M 5.5 25 L 15.5 25',
  '2': 'M 4 8 C 4 4.2 7 3 10.5 3 C 14.5 3 16.5 5.4 16.5 8.5 C 16.5 13 11 16.5 4 25 L 17 25',
  '3': 'M 4.5 6.5 C 5.6 3.8 8 3 10.5 3 C 14.2 3 16.5 5.2 16.5 8.2 C 16.5 11.2 14 13.2 10 13.5 C 14.5 13.8 17 16 17 19.2 C 17 22.8 14 25 10 25 C 7 25 4.8 23.8 3.8 21.5',
  '4': 'M 13.5 25 L 13.5 3 L 3.5 17.5 L 17.5 17.5',
  '5': 'M 16 3.5 L 5.5 3.5 L 4.8 13 C 6.2 11.8 8.2 11.2 10.5 11.2 C 14.5 11.2 17 13.8 17 18 C 17 22.4 14 25 9.8 25 C 6.8 25 4.6 23.6 3.8 21.5',
  '6': 'M 15.5 5 C 14 3.5 12 3 10.2 3 C 5.8 3 3.5 7.5 3.5 14.5 C 3.5 21.2 6.2 25 10.5 25 C 14.5 25 17 22.2 17 18.2 C 17 14.2 14.4 11.8 10.5 11.8 C 7.2 11.8 4.8 13.8 3.8 16.5',
  '7': 'M 4 3.5 L 17 3.5 L 8.2 25',
  '8': 'M 10 13.5 C 6.2 13.5 4.2 11.2 4.2 8.2 C 4.2 5 6.8 3 10 3 C 13.2 3 15.8 5 15.8 8.2 C 15.8 11.2 13.8 13.5 10 13.5 C 5.8 13.5 3.5 15.8 3.5 19.2 C 3.5 22.8 6.4 25 10 25 C 13.6 25 16.5 22.8 16.5 19.2 C 16.5 15.8 14.2 13.5 10 13.5 Z',
  '9': 'M 4.5 23 C 6 24.5 8 25 9.8 25 C 14.2 25 16.5 20.5 16.5 13.5 C 16.5 6.8 13.8 3 9.5 3 C 5.5 3 3 5.8 3 9.8 C 3 13.8 5.6 16.2 9.5 16.2 C 12.8 16.2 15.2 14.2 16.2 11.5',
  '+': 'M 10 7.5 L 10 20.5 M 3.5 14 L 16.5 14',
  '=': 'M 3.5 11 L 16.5 11 M 3.5 17.5 L 16.5 17.5',
  '?': 'M 4.5 8.5 C 4.5 5 7 3 10.2 3 C 13.8 3 16 5.2 16 8.2 C 16 11.2 13.5 12.5 11.2 14 C 10.2 14.8 10 15.8 10 18 M 10 23.5 L 10 24.5',
};

function renderMathCaptchaSvgDataUri(num1: number, num2: number): string {
  const chars = [String(num1), '+', String(num2), '=', '?'];
  const width = 164;
  const height = 46;

  // Soft randomized interference curves & dots (subtle for humans, noisy for simple OCR)
  const noiseLines: string[] = [];
  for (let i = 0; i < 3; i++) {
    const y1 = crypto.randomInt(6, height - 6);
    const y2 = crypto.randomInt(6, height - 6);
    const cy = crypto.randomInt(4, height - 4);
    const cx = crypto.randomInt(30, width - 30);
    noiseLines.push(
      `<path d="M 4 ${y1} Q ${cx} ${cy} ${width - 4} ${y2}" fill="none" stroke="#94a3b8" stroke-opacity="0.35" stroke-width="1.2" />`
    );
  }

  const noiseDots: string[] = [];
  for (let i = 0; i < 12; i++) {
    const cx = crypto.randomInt(8, width - 8);
    const cy = crypto.randomInt(6, height - 6);
    const r = (crypto.randomInt(8, 16) / 10).toFixed(1);
    noiseDots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#64748b" fill-opacity="0.25" />`);
  }

  const glyphElements = chars
    .map((ch, idx) => {
      const d = GLYPH_PATHS[ch] || '';
      const x = 14 + idx * 28 + crypto.randomInt(-2, 3);
      const y = 9 + crypto.randomInt(-2, 3);
      const rotate = ch === '+' || ch === '=' ? crypto.randomInt(-4, 5) : crypto.randomInt(-8, 9);
      const stroke = ch === '+' || ch === '=' ? '#EF3340' : '#062F57';
      const strokeWidth = (crypto.randomInt(26, 31) / 10).toFixed(1);
      return `<g transform="translate(${x} ${y}) rotate(${rotate} 10 14)"><path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" /></g>`;
    })
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img"><rect width="${width}" height="${height}" rx="8" fill="#f8fafc" />${noiseLines.join('')}${noiseDots.join('')}${glyphElements}</svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

export function isValidGuardCookie(value: string | undefined): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}

export function createGuardCookieValue(): string {
  return crypto.randomBytes(16).toString('hex');
}

export interface FormChallengePayload {
  iat: number;
  nonce: string;
  difficulty: number;
  uaHash: string;
  ipHash: string;
  cookieHash: string;
  answerHash: string;
}

export interface IssuedFormChallenge {
  token: string;
  nonce: string;
  difficulty: number;
  captchaImage: string;
  issuedAt: number;
}

/**
 * Generates an HMAC-SHA256 signed challenge token bound to User-Agent, client IP,
 * and HttpOnly cookie, paired with a vector-path SVG addition CAPTCHA (e.g. 2 + 5 = ?).
 * The answer is NEVER sent to the client — only its keyed HMAC hash is embedded in the token.
 */
export function issueFormChallenge(
  userAgent: string,
  clientIp: string,
  cookieValue: string
): IssuedFormChallenge {
  const num1 = crypto.randomInt(1, 10); // 1..9
  const num2 = crypto.randomInt(1, 10); // 1..9
  const sum = String(num1 + num2);
  const nonce = crypto.randomBytes(16).toString('hex');

  const payload: FormChallengePayload = {
    iat: Date.now(),
    nonce,
    difficulty: POW_DIFFICULTY,
    uaHash: shortHash(userAgent),
    ipHash: shortHash(clientIp),
    cookieHash: shortHash(cookieValue),
    answerHash: hashMathAnswer(nonce, sum),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');

  return {
    token: `${payloadB64}.${signature}`,
    nonce,
    difficulty: payload.difficulty,
    captchaImage: renderMathCaptchaSvgDataUri(num1, num2),
    issuedAt: payload.iat,
  };
}

function pruneUsedNonces(now: number) {
  if (usedNonces.size < 500) return;
  for (const [nonce, expiresAt] of usedNonces.entries()) {
    if (expiresAt <= now) {
      usedNonces.delete(nonce);
    }
  }
}

function recordFailedCaptchaAttempt(ip: string): { lockedOut: boolean } {
  if (!ip || ip === 'unknown') return { lockedOut: false };
  const now = Date.now();
  const attempts = (ipFailedCaptcha.get(ip) || []).filter(
    (ts) => now - ts < RATE_LIMIT_SHORT_WINDOW_MS
  );
  attempts.push(now);
  ipFailedCaptcha.set(ip, attempts);
  return { lockedOut: attempts.length > FAILED_CAPTCHA_MAX_IP };
}

export function isCaptchaLockedOut(ip: string): boolean {
  if (!ip || ip === 'unknown') return false;
  const now = Date.now();
  const attempts = (ipFailedCaptcha.get(ip) || []).filter(
    (ts) => now - ts < RATE_LIMIT_SHORT_WINDOW_MS
  );
  ipFailedCaptcha.set(ip, attempts);
  return attempts.length >= FAILED_CAPTCHA_MAX_IP;
}

export interface ChallengeVerificationResult {
  valid: boolean;
  reason?: string;
  silentDrop?: boolean;
  refreshRequired?: boolean;
  statusCode?: number;
}

/**
 * Verifies the HMAC signature, User-Agent/IP/Cookie bindings, elapsed time,
 * one-time replay protection, math CAPTCHA answer, and SHA-256 Proof-of-Work solution.
 */
export function verifyFormChallenge(params: {
  token: string | undefined;
  powSolution: string | number | undefined;
  captchaAnswer: string | number | undefined;
  userAgent: string;
  clientIp: string;
  cookieValue: string | undefined;
}): ChallengeVerificationResult {
  const { token, powSolution, captchaAnswer, userAgent, clientIp, cookieValue } = params;

  if (isCaptchaLockedOut(clientIp)) {
    return {
      valid: false,
      statusCode: 429,
      reason: 'Too many failed verification attempts. Please wait 15 minutes or call (469) 360-5805.',
    };
  }

  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return {
      valid: false,
      refreshRequired: true,
      reason: 'Missing security token. Please solve the math verification and try again.',
    };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, refreshRequired: true, reason: 'Invalid security token.' };
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, refreshRequired: true, reason: 'Invalid security signature.' };
  }

  let payload: FormChallengePayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, refreshRequired: true, reason: 'Malformed security token.' };
  }

  if (
    typeof payload.iat !== 'number' ||
    typeof payload.nonce !== 'string' ||
    typeof payload.difficulty !== 'number' ||
    typeof payload.uaHash !== 'string' ||
    typeof payload.ipHash !== 'string' ||
    typeof payload.cookieHash !== 'string' ||
    typeof payload.answerHash !== 'string'
  ) {
    return { valid: false, refreshRequired: true, reason: 'Incomplete security token.' };
  }

  // Bind token to HttpOnly session cookie
  if (!isValidGuardCookie(cookieValue) || payload.cookieHash !== shortHash(cookieValue)) {
    return {
      valid: false,
      refreshRequired: true,
      reason: 'Security session cookie missing or expired. Please refresh and try again.',
    };
  }

  // Bind token to browser User-Agent and client IP
  if (payload.uaHash !== shortHash(userAgent) || payload.ipHash !== shortHash(clientIp)) {
    return {
      valid: false,
      refreshRequired: true,
      reason: 'Session verification mismatch. Please refresh and try again.',
    };
  }

  const now = Date.now();
  const elapsed = now - payload.iat;

  if (elapsed < MIN_SUBMIT_DELAY_MS) {
    return {
      valid: false,
      silentDrop: true,
      reason: 'Form submitted too quickly.',
    };
  }

  if (elapsed > MAX_TOKEN_AGE_MS) {
    return {
      valid: false,
      refreshRequired: true,
      reason: 'Your form session expired. Please solve the new math problem and try again.',
    };
  }

  // Prevent replay of an already-used or failed nonce
  pruneUsedNonces(now);
  if (usedNonces.has(payload.nonce)) {
    return {
      valid: false,
      refreshRequired: true,
      reason: 'This verification code has already been used. Please solve the new math problem.',
    };
  }

  // Verify Math CAPTCHA answer
  const normalizedAnswer = String(captchaAnswer ?? '').trim();
  if (!/^\d{1,2}$/.test(normalizedAnswer)) {
    return {
      valid: false,
      reason: 'Please enter the numeric sum for the math verification question.',
    };
  }

  const expectedAnswerHash = hashMathAnswer(payload.nonce, normalizedAnswer);
  const ansProvidedBuf = Buffer.from(expectedAnswerHash, 'utf8');
  const ansExpectedBuf = Buffer.from(payload.answerHash, 'utf8');

  if (
    ansProvidedBuf.length !== ansExpectedBuf.length ||
    !crypto.timingSafeEqual(ansProvidedBuf, ansExpectedBuf)
  ) {
    // Burn this nonce so a bot cannot retry guesses against the same math problem
    usedNonces.set(payload.nonce, now + MAX_TOKEN_AGE_MS);
    const { lockedOut } = recordFailedCaptchaAttempt(clientIp);
    return {
      valid: false,
      refreshRequired: true,
      statusCode: lockedOut ? 429 : 400,
      reason: lockedOut
        ? 'Too many incorrect answers. Please wait 15 minutes or call (469) 360-5805.'
        : 'Incorrect math answer. Please solve the new math problem and try again.',
    };
  }

  // Verify Proof-of-Work hash
  if (powSolution === undefined || powSolution === null || String(powSolution).trim() === '') {
    return {
      valid: false,
      refreshRequired: true,
      reason: 'Security check incomplete. Please try submitting again.',
    };
  }

  const targetPrefix = '0'.repeat(Math.max(1, Math.min(payload.difficulty, 5)));
  const digest = crypto
    .createHash('sha256')
    .update(`${payload.nonce}:${String(powSolution).trim()}`)
    .digest('hex');

  if (!digest.startsWith(targetPrefix)) {
    usedNonces.set(payload.nonce, now + MAX_TOKEN_AGE_MS);
    return {
      valid: false,
      refreshRequired: true,
      reason: 'Security check failed. Please solve the new math problem and try again.',
    };
  }

  // Consume nonce on success
  usedNonces.set(payload.nonce, now + MAX_TOKEN_AGE_MS);
  return { valid: true };
}

/**
 * Sliding-window rate limiting by IP and normalized email address.
 */
export function checkRateLimit(ip: string, email: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();

  if (ip && ip !== 'unknown') {
    const existing = (ipSubmissions.get(ip) || []).filter(
      (ts) => now - ts < RATE_LIMIT_DAILY_WINDOW_MS
    );

    const recentShort = existing.filter((ts) => now - ts < RATE_LIMIT_SHORT_WINDOW_MS);
    if (recentShort.length >= RATE_LIMIT_SHORT_MAX_IP) {
      const oldest = recentShort[0];
      const retryAfterSec = Math.ceil((RATE_LIMIT_SHORT_WINDOW_MS - (now - oldest)) / 1000);
      ipSubmissions.set(ip, existing);
      return { allowed: false, retryAfterSec };
    }

    if (existing.length >= RATE_LIMIT_DAILY_MAX_IP) {
      const oldest = existing[0];
      const retryAfterSec = Math.ceil((RATE_LIMIT_DAILY_WINDOW_MS - (now - oldest)) / 1000);
      ipSubmissions.set(ip, existing);
      return { allowed: false, retryAfterSec };
    }

    existing.push(now);
    ipSubmissions.set(ip, existing);
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail) {
    const existingEmail = (emailSubmissions.get(normalizedEmail) || []).filter(
      (ts) => now - ts < RATE_LIMIT_SHORT_WINDOW_MS
    );
    if (existingEmail.length >= RATE_LIMIT_SHORT_MAX_EMAIL) {
      const oldest = existingEmail[0];
      const retryAfterSec = Math.ceil((RATE_LIMIT_SHORT_WINDOW_MS - (now - oldest)) / 1000);
      emailSubmissions.set(normalizedEmail, existingEmail);
      return { allowed: false, retryAfterSec };
    }
    existingEmail.push(now);
    emailSubmissions.set(normalizedEmail, existingEmail);
  }

  return { allowed: true };
}

// ── Spam Content & Disposable Email Detection ────────────────────────────────

const DISPOSABLE_OR_SPAM_DOMAINS = new Set([
  // Throwaway / disposable email services
  'mailinator.com',
  'guerrillamail.com',
  'guerrillamailblock.com',
  'sharklasers.com',
  'grr.la',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'yopmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'getnada.com',
  'maildrop.cc',
  'fakeinbox.com',
  'dispostable.com',
  'mailnesia.com',
  'mohmal.com',
  'tempail.com',
  'burnermail.io',
  'emailondeck.com',
  'spamgourmet.com',
  'mytemp.email',
  'mintemail.com',
  'tmpmail.org',
  'harakirimail.com',
  'example.com',
  'test.com',
  'mail.ru',
  'yandex.ru',
  'bk.ru',
  'list.ru',
  'inbox.ru',
  // High-volume China free-mail spam domains
  'qq.com',
  '163.com',
  '126.com',
  'sina.com',
  'sina.cn',
  'sohu.com',
  'yeah.net',
  'aliyun.com',
  'foxmail.com',
]);

const SPAM_PHRASES = [
  'seo services',
  'local seo',
  'off-page seo',
  'on-page seo',
  'search engine optimization',
  'first page of google',
  'top of google',
  'google ranking',
  'google maps ranking',
  'google my business',
  'google business profile',
  'rank your website',
  'link building',
  'buy backlinks',
  'backlinks',
  'guest post',
  'domain authority',
  'increase web traffic',
  'organic traffic',
  'web traffic',
  'website redesign',
  'redesign your website',
  'improve your website',
  'web design agency',
  'digital marketing agency',
  'marketing agency',
  'lead generation',
  'qualified leads',
  'b2b leads',
  'book more appointments',
  'ai receptionist',
  'ai voice agent',
  'ai chatbot',
  'contact form blasting',
  'contact form marketing',
  'mass contact form',
  'talkwithwebvisitor',
  'eric jones',
  'buy followers',
  'free seo audit',
  'free website audit',
  'loom video',
  'business funding',
  'working capital',
  'merchant cash advance',
  'unsecured loan',
  'erc refund',
  'domain renewal',
  'domain expires',
  'accessibility lawsuit',
  'ada compliance',
  'gdpr violation',
  'copyright infringement',
  'dmca notice',
  'unsubscribe',
  'opt-out',
  'opt out',
  'offshore team',
  'virtual assistant',
  'cold email',
  'verified emails',
  'cryptocurrency',
  'bitcoin investment',
  'usdt',
  'binance',
  'forex trading',
  'online casino',
  'sports betting',
  'viagra',
  'cialis',
  'essay writing',
  'onlyfans',
  'adult dating',
  'porn',
  'telegram @',
  'wa.me/',
  't.me/',
  'wechat',
  'casino bonus',
  'crypto recovery',
  'passive income',
  'click here to claim',
];

const URL_PATTERN = /(https?:\/\/|www\.|\[url=|<a\s+href)/gi;
const HTML_INJECTION_PATTERN = /<\s*(script|iframe|object|embed|form|img|svg|a\b)[^>]*>/i;
const DISALLOWED_SCRIPT_PATTERN = /[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF\u0400-\u04FF]/;
const SUSPICIOUS_SHORTENER_OR_TLD =
  /(bit\.ly|tinyurl\.com|t\.me\/|wa\.me\/|linktr\.ee|calendly\.com|loom\.com|\.(ru|cn|xyz|top|click|loan|gq|tk|pw|su|cc)\b)/i;

function looksLikeRandomGibberishName(name: string): boolean {
  const trimmed = name.trim();
  if (/\d/.test(trimmed)) return true;

  const tokens = trimmed.split(/\s+/);
  for (const token of tokens) {
    if (token.length >= 18) return true;
    if (token.length >= 8) {
      const internalCaseFlips = (token.slice(1).match(/[a-z][A-Z]/g) || []).length;
      if (internalCaseFlips >= 3) return true;
      if (/[bcdfghjklmnpqrstvwxz]{7,}/i.test(token)) return true;
    }
  }
  return false;
}

function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  if (digits === '1234567' || digits === '1234567890' || digits === '0123456789') return false;
  return true;
}

function isValidEmail(email: string): boolean {
  if (email.length < 5 || email.length > 160) return false;
  if (/[\r\n\s]/.test(email)) return false;
  return /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/.test(email);
}

export interface SubmissionValidationResult {
  ok: boolean;
  silentDrop?: boolean;
  error?: string;
}

export interface ContactSubmissionBody extends FormLeadPayload {
  botField?: string;
  website?: string;
  companyWebsite?: string;
  faxNumber?: string;
  formToken?: string;
  powSolution?: string | number;
  captchaAnswer?: string | number;
  humanVerified?: boolean;
}

/**
 * Validates required lead fields and detects automated/spam submissions.
 */
export function validateContactSubmission(
  body: ContactSubmissionBody
): SubmissionValidationResult {
  // 1. Multi-field Honeypot traps (silent drop)
  const honeypotValues = [body.botField, body.website, body.companyWebsite, body.faxNumber];
  if (honeypotValues.some((v) => typeof v === 'string' && v.trim().length > 0)) {
    return { ok: false, silentDrop: true };
  }

  const name = String(body.fullName || body.name || '').trim();
  const email = String(body.email || '').trim();
  const phone = String(body.phone || '').trim();
  const company = String(body.companyName || body.company || '').trim();
  const address = String(body.address || body.projectAddress || '').trim();
  const message = String(
    body.message || body.comments || body.notes || body.projectDescription || ''
  ).trim();

  // 2. Basic required fields & length limits
  if (name.length < 2 || name.length > 100) {
    return { ok: false, error: 'Please enter a valid full name (2–100 characters).' };
  }

  if (!isValidEmail(email)) {
    return { ok: false, error: 'Please enter a valid business or personal email address.' };
  }

  if (!isValidPhone(phone)) {
    return { ok: false, error: 'Please enter a valid phone number.' };
  }

  if (company.length > 140 || address.length > 220 || message.length > 3000) {
    return { ok: false, error: 'One or more form fields exceed the maximum allowed length.' };
  }

  // 3. Disposable / high-spam email domain check
  const emailDomain = email.split('@')[1]?.toLowerCase() || '';
  if (
    DISPOSABLE_OR_SPAM_DOMAINS.has(emailDomain) ||
    emailDomain.endsWith('.cn') ||
    emailDomain.endsWith('.ru') ||
    emailDomain.endsWith('.xyz') ||
    emailDomain.endsWith('.top')
  ) {
    return { ok: false, silentDrop: true };
  }

  // 4. HTML / Script injection check
  const allText = `${name}\n${company}\n${address}\n${message}`;
  if (HTML_INJECTION_PATTERN.test(allText)) {
    return { ok: false, silentDrop: true };
  }

  // 5. Disallowed scripts (CJK / Cyrillic spam on a US EN/ES commercial painting site)
  if (DISALLOWED_SCRIPT_PATTERN.test(allText)) {
    return { ok: false, silentDrop: true };
  }

  // 6. URLs in identity/contact fields are always spam
  if (URL_PATTERN.test(name) || URL_PATTERN.test(company) || URL_PATTERN.test(address)) {
    return { ok: false, silentDrop: true };
  }

  // 7. Gibberish bot-generated name detection
  if (looksLikeRandomGibberishName(name)) {
    return { ok: false, silentDrop: true };
  }

  // 8. Spam links & spam phrases in message
  const messageUrls = message.match(URL_PATTERN) || [];
  if (messageUrls.length >= 1 || SUSPICIOUS_SHORTENER_OR_TLD.test(message)) {
    return { ok: false, silentDrop: true };
  }

  const lowerCombined = `${company} ${message}`.toLowerCase();
  if (SPAM_PHRASES.some((phrase) => lowerCombined.includes(phrase))) {
    return { ok: false, silentDrop: true };
  }

  return { ok: true };
}
