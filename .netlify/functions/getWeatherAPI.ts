export const handler = async (event: any, context: any) => {
  const configuredOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const origin = event.headers.origin || event.headers.Origin || '';
  const forwardedProtocol = event.headers['x-forwarded-proto'] || 'https';
  const host = event.headers.host || '';
  const ownOrigin = host ? `${forwardedProtocol}://${host}` : '';
  const allowedOrigins = [
    ...configuredOrigins,
    ownOrigin,
    'http://localhost:3000',
    'http://127.0.0.1:3000'
  ].filter(Boolean);
  const corsHeaders = {
    'Access-Control-Allow-Origin': origin || ownOrigin,
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Vary': 'Origin'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }


  // Browsers do not send Origin on same-origin GET requests, so also accept the
  // Referer or Sec-Fetch-Site headers. Bare requests (curl, scripts) are refused
  // so nobody can drain the provider quota from outside the site.
  const referer = event.headers?.referer || event.headers?.Referer || '';
  let refererOrigin = '';
  try { refererOrigin = referer ? new URL(referer).origin : ''; } catch { refererOrigin = ''; }
  const fetchSite = event.headers?.['sec-fetch-site'] || '';
  const requestAllowed = origin
    ? allowedOrigins.includes(origin)
    : (refererOrigin ? allowedOrigins.includes(refererOrigin) : fetchSite === 'same-origin');
  if (!requestAllowed) {
    return {
      statusCode: 403,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'غير مصرح به من هذا المصدر' }),
    };
  }

  const { lat, lon } = event.queryStringParameters || {};
  if (!lat || !lon) {
    return {
      statusCode: 400,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'خط العرض وخط الطول مطلوبان' }),
    };
  }

  const API_KEY = process.env.WEATHERAPI_KEY;
  if (!API_KEY) {
    return {
      statusCode: 503,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'مصدر الطقس غير مهيأ بعد' }),
    };
  }

  const currentUrl = `https://api.weatherapi.com/v1/current.json?key=${API_KEY}&q=${lat},${lon}&aqi=no&lang=ar`;
  const forecastUrl = `https://api.weatherapi.com/v1/forecast.json?key=${API_KEY}&q=${lat},${lon}&days=3&aqi=no&lang=ar`;

  try {
    const [currentRes, forecastRes] = await Promise.all([
      fetch(currentUrl),
      fetch(forecastUrl)
    ]);

    if (!currentRes.ok || !forecastRes.ok) {
      throw new Error('فشل الاتصال بـ WeatherAPI.com');
    }

    const currentData = await currentRes.json();
    const forecastData = await forecastRes.json();

    return {
      statusCode: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=600',
      },
      body: JSON.stringify({
        current: currentData,
        forecast: forecastData
      }),
    };
  } catch (error) {
    console.error('خطأ في دالة Netlify:', error);
    return {
      statusCode: 500,
      headers: corsHeaders,
      body: JSON.stringify({ error: 'فشل جلب البيانات من WeatherAPI.com' }),
    };
  }
};
