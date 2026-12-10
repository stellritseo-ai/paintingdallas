import { NextRequest, NextResponse } from 'next/server';
import {
  createGuardCookieValue,
  FORM_GUARD_COOKIE_NAME,
  issueFormChallenge,
  isValidGuardCookie,
} from '@/lib/anti-bot';
import {
  getClientIp,
  getRequestCountry,
  isBlockedBotUserAgent,
  isBlockedCountry,
  isValidSameOriginRequest,
} from '@/lib/security-config';

export async function GET(request: NextRequest) {
  const country = getRequestCountry(request.headers);
  if (isBlockedCountry(country, { strictMissingInProd: true })) {
    return NextResponse.json(
      { success: false, error: 'Access denied from your region.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const userAgent = request.headers.get('user-agent') || '';
  if (isBlockedBotUserAgent(userAgent, true) || !isValidSameOriginRequest(request.headers)) {
    return NextResponse.json(
      { success: false, error: 'Automated or unauthorized requests are not permitted.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // Reuse existing valid HttpOnly session binding cookie so multiple forms on the
  // same page (e.g. Contact + EstimateModal) stay compatible without invalidating each other.
  const existingCookie = request.cookies.get(FORM_GUARD_COOKIE_NAME)?.value;
  const cookieValue = isValidGuardCookie(existingCookie)
    ? existingCookie
    : createGuardCookieValue();

  const clientIp = getClientIp(request.headers);
  const challenge = issueFormChallenge(userAgent, clientIp, cookieValue);

  const response = NextResponse.json(
    {
      success: true,
      token: challenge.token,
      nonce: challenge.nonce,
      difficulty: challenge.difficulty,
      captchaImage: challenge.captchaImage,
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    }
  );

  if (!isValidGuardCookie(existingCookie)) {
    response.cookies.set(FORM_GUARD_COOKIE_NAME, cookieValue, {
      httpOnly: true,
      sameSite: 'strict',
      secure: process.env.NODE_ENV === 'production',
      path: '/api',
      maxAge: 60 * 60 * 4, // 4 hours
    });
  }

  return response;
}
