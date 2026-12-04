import crypto from 'crypto';
import type { FormLeadPayload } from './email';

// ── Configuration ────────────────────────────────────────────────────────────
const POW_DIFFICULTY = 3; // 3 leading hex zeros (~4,096 SHA-256 iterations; ~20-60ms in browser)
const MIN_SUBMIT_DELAY_MS = 2500; // Humans cannot fill and submit a form in < 2.5 seconds
const MAX_TOKEN_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours
const RATE_LIMIT_SHORT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_SHORT_MAX_IP = 3;
const RATE_LIMIT_SHORT_MAX_EMAIL = 2;
const RATE_LIMIT_DAILY_WINDOW_MS = 24 * 60 * 60 * 1000; // 24 hours
const RATE_LIMIT_DAILY_MAX_IP = 10;

// In-memory replay & rate-limit stores (per serverless instance)
const usedNonces = new Map<string, number>();
const ipSubmissions = new Map<string, number[]>();
const emailSubmissions = new Map<string, number[]>();

function getSigningKey(): Buffer {
  const rawSecret =
    process.env.FORM_TOKEN_SECRET ||
    process.env.ZOHO_PASS ||
    'painting-dallas-form-guard-default-key-v1';
  return crypto.createHash('sha256').update(rawSecret).digest();
}

function hashUserAgent(userAgent: string): string {
  return crypto
    .createHash('sha256')
    .update((userAgent || '').trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
}

export interface FormChallengePayload {
  iat: number;
  nonce: string;
  difficulty: number;
  uaHash: string;
}

export interface IssuedFormChallenge {
  token: string;
  nonce: string;
  difficulty: number;
  issuedAt: number;
}

/**
 * Generates an HMAC-SHA256 signed challenge token bound to the caller's User-Agent
 * with a Proof-of-Work salt and timestamp.
 */
export function issueFormChallenge(userAgent: string): IssuedFormChallenge {
  const payload: FormChallengePayload = {
    iat: Date.now(),
    nonce: crypto.randomBytes(12).toString('hex'),
    difficulty: POW_DIFFICULTY,
    uaHash: hashUserAgent(userAgent),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSigningKey())
    .update(payloadB64)
    .digest('base64url');

  return {
    token: `${payloadB64}.${signature}`,
    nonce: payload.nonce,
    difficulty: payload.difficulty,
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

export interface ChallengeVerificationResult {
  valid: boolean;
  reason?: string;
  silentDrop?: boolean;
}

/**
 * Verifies the HMAC signature, User-Agent binding, elapsed time, one-time replay protection,
 * and SHA-256 Proof-of-Work solution.
 */
export function verifyFormChallenge(
  token: string | undefined,
  powSolution: string | number | undefined,
  userAgent: string
): ChallengeVerificationResult {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, reason: 'Missing verification token. Please refresh and try again.' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Invalid verification token.' };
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
    return { valid: false, reason: 'Invalid security signature.' };
  }

  let payload: FormChallengePayload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'Malformed security token.' };
  }

  if (
    typeof payload.iat !== 'number' ||
    typeof payload.nonce !== 'string' ||
    typeof payload.difficulty !== 'number' ||
    typeof payload.uaHash !== 'string'
  ) {
    return { valid: false, reason: 'Incomplete security token.' };
  }

  // Bind token to the same browser User-Agent
  if (payload.uaHash !== hashUserAgent(userAgent)) {
    return { valid: false, reason: 'Browser verification mismatch. Please refresh and try again.' };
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
      reason: 'Your form session expired. Please complete the verification check again.',
    };
  }

  // Prevent replay of an already-submitted token
  pruneUsedNonces(now);
  if (usedNonces.has(payload.nonce)) {
    return {
      valid: false,
      reason: 'This form submission was already processed. Please refresh to submit another request.',
    };
  }

  // Verify Proof-of-Work hash
  if (powSolution === undefined || powSolution === null || String(powSolution).trim() === '') {
    return {
      valid: false,
      reason: 'Please complete the human verification checkbox before submitting.',
    };
  }

  const targetPrefix = '0'.repeat(Math.max(1, Math.min(payload.difficulty, 5)));
  const digest = crypto
    .createHash('sha256')
    .update(`${payload.nonce}:${String(powSolution).trim()}`)
    .digest('hex');

  if (!digest.startsWith(targetPrefix)) {
    return {
      valid: false,
      reason: 'Human verification failed. Please re-check the verification box and try again.',
    };
  }

  // Consume nonce
  usedNonces.set(payload.nonce, now + MAX_TOKEN_AGE_MS);
  return { valid: true };
}

/**
 * Sliding-window rate limiting by IP and normalized email address.
 */
export function checkRateLimit(ip: string, email: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();

  // Prune and check IP limits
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

  // Prune and check Email limits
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
  'first page of google',
  'google ranking',
  'rank your website',
  'link building',
  'buy backlinks',
  'guest post',
  'domain authority',
  'increase web traffic',
  'web traffic',
  'website redesign proposal',
  'contact form blasting',
  'contact form marketing',
  'mass contact form',
  'talkwithwebvisitor',
  'eric jones',
  'buy followers',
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
  'casino bonus',
  'crypto recovery',
  'passive income',
  'click here to claim',
];

const URL_PATTERN = /(https?:\/\/|www\.|\[url=|<a\s+href)/gi;
const HTML_INJECTION_PATTERN = /<\s*(script|iframe|object|embed|form|img|svg|a\b)[^>]*>/i;
const DISALLOWED_SCRIPT_PATTERN = /[\u4E00-\u9FFF\u3400-\u4DBF\u3040-\u30FF\uAC00-\uD7AF\u0400-\u04FF]/;
const SUSPICIOUS_SHORTENER_OR_TLD =
  /(bit\.ly|tinyurl\.com|t\.me\/|wa\.me\/|\.(ru|cn|xyz|top|click|loan|gq|tk|pw)\b)/i;

function looksLikeRandomGibberishName(name: string): boolean {
  const trimmed = name.trim();
  // Real human names don't contain digits
  if (/\d/.test(trimmed)) return true;

  // Check for random mixed-case strings like "xK9mPqRzLwVn"
  const tokens = trimmed.split(/\s+/);
  for (const token of tokens) {
    if (token.length >= 18) return true; // Single unbroken 18+ char name token
    if (token.length >= 8) {
      // Count internal lowercase->uppercase transitions (e.g. aBcDeFg)
      const internalCaseFlips = (token.slice(1).match(/[a-z][A-Z]/g) || []).length;
      if (internalCaseFlips >= 3) return true;
      // 7+ consecutive consonants (excluding y)
      if (/[bcdfghjklmnpqrstvwxz]{7,}/i.test(token)) return true;
    }
  }
  return false;
}

function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return false;
  // Reject all identical digits like 0000000000 or 1111111111
  if (/^(\d)\1+$/.test(digits)) return false;
  // Reject obvious dummy sequences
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
  humanVerified?: boolean;
}

/**
 * Validates required lead fields and detects automated/spam submissions.
 * Bots caught by honeypot or clear spam heuristics return `silentDrop: true`
 * so the API can respond with a fake 200 OK without alerting or training the bot.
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

  // 3. Disposable / Chinese spam email domain check
  const emailDomain = email.split('@')[1]?.toLowerCase() || '';
  if (
    DISPOSABLE_OR_SPAM_DOMAINS.has(emailDomain) ||
    emailDomain.endsWith('.cn') ||
    emailDomain.endsWith('.ru')
  ) {
    return { ok: false, silentDrop: true };
  }

  // 4. HTML / Script injection check
  const allText = `${name}\n${company}\n${address}\n${message}`;
  if (HTML_INJECTION_PATTERN.test(allText)) {
    return { ok: false, silentDrop: true };
  }

  // 5. Disallowed scripts (Chinese/Japanese/Korean/Cyrillic spam on a US EN/ES commercial painting site)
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
  if (messageUrls.length >= 2 || SUSPICIOUS_SHORTENER_OR_TLD.test(message)) {
    return { ok: false, silentDrop: true };
  }

  const lowerCombined = `${company} ${message}`.toLowerCase();
  if (SPAM_PHRASES.some((phrase) => lowerCombined.includes(phrase))) {
    return { ok: false, silentDrop: true };
  }

  return { ok: true };
}
