import { NextRequest, NextResponse } from 'next/server';
import {
  getRequestCountry,
  isAllowedSearchBot,
  isBlockedBotUserAgent,
  isBlockedCountry,
  isValidSameOriginRequest,
} from '@/lib/security-config';

const BLOCKED_GEO_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Access Restricted | Painting Dallas</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #03182E; color: #f8fafc; min-height: 100vh; display: grid; place-items: center; padding: 24px; }
    .card { max-width: 460px; background: #062F57; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; padding: 32px; text-align: center; box-shadow: 0 20px 50px rgba(0,0,0,0.4); }
    h1 { margin: 0 0 12px; font-size: 22px; letter-spacing: -0.02em; }
    p { margin: 0; font-size: 14px; line-height: 1.6; color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Access Not Available in Your Region</h1>
    <p>Painting Dallas serves commercial properties exclusively in the Dallas–Fort Worth, Texas metroplex. Access from your country is currently restricted.</p>
  </div>
</body>
</html>`;

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isApiRoute = pathname.startsWith('/api/');
  const userAgent = request.headers.get('user-agent') || '';

  // 1. Unwanted Robot / Scraper / Automated Client Blocking
  if (isBlockedBotUserAgent(userAgent, isApiRoute)) {
    if (isApiRoute) {
      return NextResponse.json(
        { success: false, error: 'Automated requests are not permitted.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return new NextResponse('Forbidden', {
      status: 403,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  // 2. Strict Country Allowlist: ONLY allow USA (US) and Nepal (NP); block all other countries.
  // Preserve verified search engine indexing (Googlebot, Bingbot, etc.) on public GET/HEAD pages only.
  const country = getRequestCountry(request.headers);
  const isSearchCrawlerPageRead =
    !isApiRoute &&
    (request.method === 'GET' || request.method === 'HEAD') &&
    isAllowedSearchBot(userAgent);

  if (
    !isSearchCrawlerPageRead &&
    isBlockedCountry(country, { strictMissingInProd: isApiRoute })
  ) {
    if (isApiRoute) {
      return NextResponse.json(
        { success: false, error: 'Access denied from your region.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return new NextResponse(BLOCKED_GEO_HTML, {
      status: 403,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  // 3. Enforce Same-Origin & Fetch Metadata on ALL API routes (both token issuance & form POST)
  if (isApiRoute) {
    if (!isValidSameOriginRequest(request.headers)) {
      return NextResponse.json(
        { success: false, error: 'Invalid request origin.' },
        {
          status: 403,
          headers: {
            'Cache-Control': 'no-store',
            Vary: 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site, Origin',
          },
        }
      );
    }
  }

  const response = NextResponse.next();

  // Add Vary header on API responses so CDN caches never mix Fetch Metadata states
  if (isApiRoute) {
    response.headers.set('Vary', 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site, Origin');
    response.headers.set('Cache-Control', 'no-store');
  }

  return response;
}

export const config = {
  matcher: [
    /*
     * Run on all pages and API routes; skip static Next.js build assets and static files
     * (images, favicons, manifest) for optimal performance.
     */
    '/((?!_next/static|_next/image|images/|favicon|android-chrome|apple-touch-icon|robots\\.txt|sitemap\\.xml).*)',
  ],
};
