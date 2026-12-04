import { NextRequest, NextResponse } from 'next/server';
import { issueFormChallenge } from '@/lib/anti-bot';
import {
  getRequestCountry,
  isBlockedBotUserAgent,
  isBlockedCountry,
} from '@/lib/security-config';

export async function GET(request: NextRequest) {
  const country = getRequestCountry(request.headers);
  if (isBlockedCountry(country)) {
    return NextResponse.json(
      { success: false, error: 'Access denied from your region.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const userAgent = request.headers.get('user-agent') || '';
  if (isBlockedBotUserAgent(userAgent, true)) {
    return NextResponse.json(
      { success: false, error: 'Automated requests are not permitted.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const challenge = issueFormChallenge(userAgent);

  return NextResponse.json(
    {
      success: true,
      token: challenge.token,
      nonce: challenge.nonce,
      difficulty: challenge.difficulty,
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
}
