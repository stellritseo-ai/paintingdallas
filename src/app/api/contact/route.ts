import { NextRequest, NextResponse } from 'next/server';
import { sendLeadNotification } from '@/lib/email';
import {
  checkRateLimit,
  type ContactSubmissionBody,
  FORM_GUARD_COOKIE_NAME,
  validateContactSubmission,
  verifyFormChallenge,
} from '@/lib/anti-bot';
import {
  getClientIp,
  getRequestCountry,
  isBlockedBotUserAgent,
  isBlockedCountry,
  isValidSameOriginRequest,
} from '@/lib/security-config';

const SILENT_SUCCESS_RESPONSE = {
  success: true,
  message: 'Your estimate request has been submitted successfully. We will follow up shortly!',
};

export async function POST(request: NextRequest) {
  try {
    // 1. Strict Country Allowlist: ONLY USA (US) and Nepal (NP) allowed
    const country = getRequestCountry(request.headers);
    if (isBlockedCountry(country, { strictMissingInProd: true })) {
      return NextResponse.json(
        { success: false, error: 'Access denied from your region.' },
        { status: 403 }
      );
    }

    // 2. Bot User-Agent & Same-Origin Verification
    const userAgent = request.headers.get('user-agent') || '';
    if (isBlockedBotUserAgent(userAgent, true) || !isValidSameOriginRequest(request.headers)) {
      return NextResponse.json(
        { success: false, error: 'Automated or unauthorized requests are not permitted.' },
        { status: 403 }
      );
    }

    // 3. Enforce JSON Content-Type and reasonable body size (< 24 KB)
    const contentType = request.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return NextResponse.json(
        { success: false, error: 'Invalid request format.' },
        { status: 415 }
      );
    }

    const rawText = await request.text();
    if (rawText.length > 24_576) {
      return NextResponse.json(
        { success: false, error: 'Request payload is too large.' },
        { status: 413 }
      );
    }

    let body: ContactSubmissionBody;
    try {
      body = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { success: false, error: 'Malformed JSON request.' },
        { status: 400 }
      );
    }

    // 4. Honeypot & Content/Spam Validation
    const validation = validateContactSubmission(body);
    if (!validation.ok) {
      if (validation.silentDrop) {
        console.warn('[anti-bot] Silently dropped suspected bot/spam submission', {
          country,
          source: body.source,
        });
        return NextResponse.json(SILENT_SUCCESS_RESPONSE, { status: 200 });
      }
      return NextResponse.json(
        { success: false, error: validation.error || 'Please check your form entries.' },
        { status: 400 }
      );
    }

    // 5. Verify HMAC Token, HttpOnly Cookie, IP/UA Binding, Timing, Math CAPTCHA & SHA-256 PoW
    const clientIp = getClientIp(request.headers);
    const cookieValue = request.cookies.get(FORM_GUARD_COOKIE_NAME)?.value;

    const challengeResult = verifyFormChallenge({
      token: body.formToken,
      powSolution: body.powSolution,
      captchaAnswer: body.captchaAnswer,
      userAgent,
      clientIp,
      cookieValue,
    });

    if (!challengeResult.valid) {
      if (challengeResult.silentDrop) {
        console.warn('[anti-bot] Silently dropped too-fast submission', {
          country,
          source: body.source,
        });
        return NextResponse.json(SILENT_SUCCESS_RESPONSE, { status: 200 });
      }
      return NextResponse.json(
        {
          success: false,
          refreshRequired: Boolean(challengeResult.refreshRequired),
          error:
            challengeResult.reason ||
            'Please solve the math verification question and try again.',
        },
        { status: challengeResult.statusCode || 400 }
      );
    }

    // 6. Rate Limiting (per IP and per Email)
    const rateLimit = checkRateLimit(clientIp, body.email || '');
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Too many requests submitted recently. Please wait a few minutes or call us directly at (469) 360-5805.',
        },
        {
          status: 429,
          headers: rateLimit.retryAfterSec
            ? { 'Retry-After': String(rateLimit.retryAfterSec) }
            : undefined,
        }
      );
    }

    // 7. Send verified lead notification via Zoho SMTP
    const info = await sendLeadNotification(body, {
      ip: clientIp,
      country,
      verified: true,
    });

    return NextResponse.json(
      {
        success: true,
        message: 'Your estimate request has been submitted successfully. We will follow up shortly!',
        messageId: info.messageId,
      },
      { status: 200 }
    );
  } catch (error: unknown) {
    console.error('Error handling contact form submission:', error);
    return NextResponse.json(
      {
        success: false,
        error:
          'Failed to send estimate request. Please call us directly at (469) 360-5805.',
      },
      { status: 500 }
    );
  }
}
