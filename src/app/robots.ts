import { MetadataRoute } from 'next';

const BLOCKED_CRAWLERS = [
  // Chinese & regional crawlers
  'Baiduspider',
  'Baiduspider-image',
  'Bytespider',
  'Sogou',
  'Sogou web spider',
  'Sogou inst spider',
  'YisouSpider',
  '360Spider',
  'HaoSouSpider',
  'PetalBot',
  'ShenmaSpider',
  'YoudaoBot',
  'YandexBot',
  'Yandex',

  // Aggressive SEO & scraping bots
  'AhrefsBot',
  'SemrushBot',
  'MJ12bot',
  'DotBot',
  'BLEXBot',
  'DataForSeoBot',
  'Barkrowler',
  'Seekport',
  'SeekportBot',
  'MegaIndex',
  'Rogerbot',
  'SerpstatBot',
  'SiteAuditBot',
  'ZoominfoBot',
  'Seokicks',
  'Scrapy',

  // AI training & data harvesting crawlers
  'GPTBot',
  'ChatGPT-User',
  'OAI-SearchBot',
  'CCBot',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'cohere-ai',
  'Omgili',
  'Omgilibot',
  'Diffbot',
  'PerplexityBot',
  'Amazonbot',
  'Meta-ExternalAgent',
  'Meta-ExternalFetcher',
  'Timpibot',
  'ImagesiftBot',
  'FriendlyCrawler',
  'AI2Bot',
  'PanguBot',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      // Explicitly block unwanted scrapers, AI harvesters, and spam crawlers
      ...BLOCKED_CRAWLERS.map((userAgent) => ({
        userAgent,
        disallow: ['/'],
      })),
      // Allow legitimate search engines for SEO while protecting /api/
      {
        userAgent: 'Googlebot',
        allow: '/',
        disallow: ['/api/'],
      },
      {
        userAgent: 'Googlebot-Image',
        allow: ['/images/', '/favicon.ico', '/favicon.png'],
      },
      {
        userAgent: 'Bingbot',
        allow: '/',
        disallow: ['/api/'],
      },
      {
        userAgent: 'Applebot',
        allow: '/',
        disallow: ['/api/'],
      },
      {
        userAgent: 'DuckDuckBot',
        allow: '/',
        disallow: ['/api/'],
      },
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api/'],
      },
    ],
    sitemap: 'https://paintingdallas.com/sitemap.xml',
    host: 'https://paintingdallas.com',
  };
}
