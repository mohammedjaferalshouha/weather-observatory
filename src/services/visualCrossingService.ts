import { Coordinates } from '../types';

const FUNCTIONS_BASE = (
  import.meta.env.VITE_WEATHER_FUNCTIONS_BASE ||
  '/.netlify/functions'
).replace(/\/$/, '');
const NETLIFY_FUNCTION_URL = `${FUNCTIONS_BASE}/getVisualCrossing`;

export interface VisualCrossingData {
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

// Visual Crossing icon set 2 names -> WMO weather codes. Unknown icons fall back to
// "overcast" (3) instead of "clear" (0) so bad data never shows a false sunny icon.
function getWeatherCodeFromIcon(icon: string): number {
  const mapping: Record<string, number> = {
    'clear-day': 0,
    'clear-night': 0,
    'partly-cloudy-day': 2,
    'partly-cloudy-night': 2,
    'cloudy': 3,
    'wind': 3,
    'fog': 45,
    'showers-day': 80,
    'showers-night': 80,
    'rain': 61,
    'sleet': 66,
    'snow': 71,
    'snow-showers-day': 85,
    'snow-showers-night': 85,
    'hail': 77,
    'thunder': 95,
    'thunder-rain': 95,
    'thunder-showers-day': 95,
    'thunder-showers-night': 95,
    'thunderstorm': 95,
  };
  return mapping[icon] ?? 3;
}

export async function fetchVisualCrossingData(coords: Coordinates): Promise<VisualCrossingData | null> {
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
      console.error('Visual Crossing response not OK:', res.status);
      return null;
    }
    if (!(res.headers.get('content-type') ?? '').includes('json')) return null;
    const data = await res.json();

    if (!data.currentConditions) {
      console.error('لا توجد بيانات حالية في الـ response', data);
      return null;
    }

    const currentData = data.currentConditions;
    const daily = data.days.map((day: any) => {
      const hourly = day.hours?.map((hour: any) => ({
        time: hour.datetime,
        temperature_2m: hour.temp,
        weathercode: getWeatherCodeFromIcon(hour.icon),
        windspeed_10m: hour.windspeed,
        relativehumidity_2m: hour.humidity,
        precipitation: hour.precip,
        rain: hour.precip,
        modelTemps: { ecmwf: null, gfs: null, icon: null, gem: null, jma: null },
      })) || [];

      return {
        date: day.datetime + 'T12:00:00Z',
        weathercode: getWeatherCodeFromIcon(day.icon),
        temperature_2m_max: day.tempmax,
        temperature_2m_min: day.tempmin,
        precipitation_sum: day.precip,
        hourly: hourly,
      };
    });

    return {
      current: {
        time: currentData.datetime,
        temperature_2m: currentData.temp,
        weathercode: getWeatherCodeFromIcon(currentData.icon),
        windspeed_10m: currentData.windspeed,
        relativehumidity_2m: currentData.humidity,
        precipitation: currentData.precip,
        rain: currentData.precip,
        feelslike: currentData.feelslike,
        condition: currentData.conditions,
      },
      daily,
    };
  } catch (err) {
    console.error('Visual Crossing fetch error:', err);
    return null;
  }
}
