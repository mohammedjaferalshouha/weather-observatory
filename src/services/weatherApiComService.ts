import { Coordinates } from '../types';

const FUNCTIONS_BASE = (
  import.meta.env.VITE_WEATHER_FUNCTIONS_BASE ||
  '/.netlify/functions'
).replace(/\/$/, '');
const NETLIFY_FUNCTION_URL = `${FUNCTIONS_BASE}/getWeatherAPI`;

// WeatherAPI.com condition codes -> WMO weather codes used everywhere else in the app.
// (codes from WeatherAPI.com's published condition list)
const WEATHERAPI_TO_WMO: Record<number, number> = {
  1000: 0, 1003: 2, 1006: 3, 1009: 3, 1030: 45, 1063: 61, 1066: 71, 1069: 66, 1072: 56,
  1087: 95, 1114: 73, 1117: 75, 1135: 45, 1147: 48, 1150: 51, 1153: 51, 1168: 56, 1171: 57,
  1180: 61, 1183: 61, 1186: 63, 1189: 63, 1192: 65, 1195: 65, 1198: 66, 1201: 67, 1204: 66,
  1207: 67, 1210: 71, 1213: 71, 1216: 73, 1219: 73, 1222: 75, 1225: 75, 1237: 77, 1240: 80,
  1243: 81, 1246: 82, 1249: 85, 1252: 86, 1255: 85, 1258: 86, 1261: 77, 1264: 77, 1273: 95,
  1276: 95, 1279: 96, 1282: 99
};
const toWmo = (code: unknown) => WEATHERAPI_TO_WMO[Number(code)] ?? 3;

export interface WeatherApiComData {
  current: {
    time: string;
    temperature_2m: number;
    weathercode: number;
    windspeed_10m: number;
    relativehumidity_2m: number;
    precipitation: number;
    rain: number;
    feelslike: number;
    condition: string;
  };
  daily: {
    date: string;
    weathercode: number;
    temperature_2m_max: number;
    temperature_2m_min: number;
    precipitation_sum: number;
    hourly?: any[];
  }[];
}

export async function fetchWeatherApiComData(coords: Coordinates): Promise<WeatherApiComData | null> {
  if (import.meta.env.DEV && !import.meta.env.VITE_WEATHER_FUNCTIONS_BASE) {
    return null;
  }
  const { lat, lon } = coords;

  const url = new URL(NETLIFY_FUNCTION_URL, window.location.origin);
  url.searchParams.set('lat', lat.toString());
  url.searchParams.set('lon', lon.toString());

  try {
    const res = await fetch(url.toString());
    if (!res.ok) {
      console.error('WeatherAPI.com response not OK:', res.status);
      return null;
    }
    if (!(res.headers.get('content-type') ?? '').includes('json')) return null;
    const data = await res.json();

    // التحقق من وجود البيانات بالهيكل الصحيح
    if (!data.current?.current) {
      console.error('WeatherAPI.com: لا توجد بيانات حالية', data);
      return null;
    }

    const currentData = data.current.current;
    const forecastday = data.forecast?.forecast?.forecastday;
    if (!forecastday || !Array.isArray(forecastday)) {
      console.error('WeatherAPI.com: لا توجد بيانات توقعات', data);
      return null;
    }

    // تجهيز التوقعات اليومية مع التحقق من وجود بيانات الساعات
    const daily = forecastday.map((day: any) => {
      const hourly = day.hour?.map((hour: any) => {
        return {
          time: hour.time,
          temperature_2m: hour.temp_c,
          weathercode: toWmo(hour.condition?.code),
          windspeed_10m: hour.wind_kph,
          relativehumidity_2m: hour.humidity || 0,
          precipitation: hour.precip_mm || 0,
          rain: hour.precip_mm || 0,
          modelTemps: { ecmwf: null, gfs: null, icon: null, gem: null, jma: null },
        };
      }) || [];

      return {
        date: day.date + 'T12:00:00Z',
        weathercode: toWmo(day.day?.condition?.code),
        temperature_2m_max: day.day?.maxtemp_c || 0,
        temperature_2m_min: day.day?.mintemp_c || 0,
        precipitation_sum: day.day?.totalprecip_mm || 0,
        hourly: hourly,
      };
    });

    return {
      current: {
        time: currentData.last_updated,
        temperature_2m: currentData.temp_c,
        weathercode: toWmo(currentData.condition?.code),
        windspeed_10m: currentData.wind_kph,
        relativehumidity_2m: currentData.humidity || 0,
        precipitation: currentData.precip_mm || 0,
        rain: currentData.precip_mm || 0,
        feelslike: currentData.feelslike_c || 0,
        condition: currentData.condition?.text || 'غير معروف',
      },
      daily,
    };
  } catch (err) {
    console.error('WeatherAPI.com fetch error:', err);
    return null;
  }
}
