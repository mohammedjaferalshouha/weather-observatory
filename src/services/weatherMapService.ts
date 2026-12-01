import {
  Language,
  TropicalCycloneFeature,
  WeatherMapField,
  WeatherMapPoint
} from '../types';
import { forecastValidTime } from './dwdRuns';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const AIR_QUALITY_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const READING_CACHE_TTL = 8 * 60 * 1000;
const readingCache = new Map<string, { expiresAt: number; point: WeatherMapPoint }>();

const labelFor = (
  field: WeatherMapField,
  value: number,
  language: Language,
  direction?: number
) => {
  if (field === 'temperature') return `${Math.round(value)}°`;
  if (field === 'precipitation') {
    return `${value.toFixed(value < 1 ? 1 : 0)} ${language === 'ar' ? 'ملم خلال 6 ساعات' : 'mm in 6 h'}`;
  }
  if (field === 'clouds' || field === 'humidity') return `${Math.round(value)}٪`;
  if (field === 'wind') {
    // Arrow points where the wind blows TO (like the barbs); direction is where it comes FROM.
    const directions = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];
    const arrow = direction === undefined ? '' : `${directions[Math.round(((direction + 180) % 360) / 45) % 8]} `;
    const kmh = Math.round(value * 1.852);
    return language === 'ar'
      ? `${arrow}${Math.round(value)} عقدة (${kmh} كم/س)`
      : `${arrow}${Math.round(value)} kn (${kmh} km/h)`;
  }
  if (field === 'pressure') {
    return `${Math.round(value)} ${language === 'ar' ? 'هكتوباسكال' : 'hPa'}`;
  }
  if (field === 'uv') return value.toFixed(1);
  if (field === 'dust') {
    return `${Math.round(value)} ${language === 'ar' ? 'ميكروغرام/م³' : 'µg/m³'}`;
  }
  return String(Math.round(value));
};

const fetchJson = async (url: URL, signal: AbortSignal | undefined) => {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`MAP_READING_FAILED_${response.status}`);
  return response.json();
};

/**
 * Fetches one value only for the location selected by the user.
 * It never participates in drawing the weather map, so a failed reading cannot
 * hide, crop or retry the global raster layer.
 */
export async function fetchWeatherMapReading(
  coordinates: { lat: number; lon: number },
  field: WeatherMapField,
  language: Language,
  forecastHour = 0,
  signal?: AbortSignal,
  /** Valid time the map actually draws (DWD 3-hourly steps); the reading uses the same hour. */
  validTime?: string,
  /** Open-Meteo model the map draws for this field ('dwd' = DWD tiles → ICON, 1000 hPa humidity). */
  mapModel = 'dwd'
): Promise<WeatherMapPoint | null> {
  if (field === 'none') return null;
  const cacheKey = [
    coordinates.lat.toFixed(3),
    coordinates.lon.toFixed(3),
    field,
    language,
    forecastHour,
    validTime ?? '',
    mapModel
  ].join('|');
  const cached = readingCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.point;

  let value: number;
  let direction: number | undefined;

  // Point readings come from Open-Meteo (about 1 s) instead of DWD GetFeatureInfo
  // (7–15 s per request). The forecast model is DWD ICON, the same one the map draws.
  const target = (validTime ?? new Date(Date.now() + forecastHour * 3600000).toISOString()).slice(0, 13);
  const airQuality = field === 'uv' || field === 'dust';
  const variables: Record<Exclude<WeatherMapField, 'none'>, string> = {
    temperature: 'temperature_2m',
    precipitation: 'precipitation',
    clouds: 'cloud_cover',
    wind: 'wind_speed_10m,wind_direction_10m',
    // DWD's humidity map is at 1000 hPa; the model grids draw 2 m humidity.
    humidity: mapModel === 'dwd' ? 'relative_humidity_1000hPa' : 'relative_humidity_2m',
    pressure: 'pressure_msl',
    uv: 'uv_index_clear_sky',
    dust: 'dust'
  };
  const url = new URL(airQuality ? AIR_QUALITY_URL : FORECAST_URL);
  url.searchParams.set('latitude', coordinates.lat.toFixed(3));
  url.searchParams.set('longitude', coordinates.lon.toFixed(3));
  url.searchParams.set('hourly', variables[field]);
  url.searchParams.set('forecast_days', '4');
  url.searchParams.set('timezone', 'UTC');
  // Same model the map draws: the selected model's grid, or ICON for DWD's tiles.
  if (!airQuality) url.searchParams.set('models', mapModel === 'dwd' ? 'icon_seamless' : mapModel);
  if (!airQuality) url.searchParams.set('wind_speed_unit', 'kn');
  const payload = await fetchJson(url, signal);
  const times: string[] = payload.hourly?.time ?? [];
  const index = times.findIndex((time) => time.startsWith(target));
  if (index < 0) throw new Error('MAP_READING_EMPTY');
  const series = (name: string): Array<number | null> => payload.hourly?.[name] ?? [];
  const pick = (name: string) => {
    const data = series(name)[index];
    if (typeof data !== 'number' || !Number.isFinite(data)) throw new Error('MAP_READING_EMPTY');
    return data;
  };
  if (field === 'precipitation') {
    // Same 6-hour window the map shows (TOTPREC06H ending at the next 00/06/12/18 UTC).
    // Open-Meteo hourly precipitation is the total of the preceding hour.
    const sixHours = 6 * 3600000;
    const windowEnd = new Date(Math.ceil((Date.now() + forecastHour * 3600000) / sixHours) * sixHours)
      .toISOString().slice(0, 13);
    const end = times.findIndex((time) => time.startsWith(windowEnd));
    if (end < 5) throw new Error('MAP_READING_EMPTY');
    value = series('precipitation').slice(end - 5, end + 1)
      .reduce<number>((sum, item) => sum + (typeof item === 'number' ? item : 0), 0);
  } else if (field === 'uv') {
    // The map draws the DWD daily maximum (clear sky, around noon), so the reading is
    // that day's maximum too — not the hourly value, which is 0 at night.
    const day = forecastValidTime(forecastHour, 'UVI_Global_CL').slice(0, 10);
    const values = series('uv_index_clear_sky')
      .filter((item, i): item is number => typeof item === 'number' && Number.isFinite(item) && times[i]?.startsWith(day));
    if (!values.length) throw new Error('MAP_READING_EMPTY');
    value = Math.max(...values);
  } else if (field === 'wind') {
    value = pick('wind_speed_10m');
    // Meteorological direction (where the wind comes from), as the previous DWD reading did.
    direction = pick('wind_direction_10m');
  } else {
    value = pick(variables[field]);
  }

  const point: WeatherMapPoint = {
    lat: coordinates.lat,
    lon: coordinates.lon,
    value,
    direction,
    label: labelFor(field, value, language, direction),
    color: ''
  };
  readingCache.set(cacheKey, {
    expiresAt: Date.now() + READING_CACHE_TTL,
    point
  });
  if (readingCache.size > 48) {
    readingCache.delete(readingCache.keys().next().value as string);
  }
  return point;
}

export async function fetchActiveCyclones(
  signal?: AbortSignal
): Promise<TropicalCycloneFeature[]> {
  const response = await fetch('/.netlify/functions/getCyclones', { signal });
  if (!response.ok) throw new Error('CYCLONES_FAILED');
  const payload = await response.json();
  const features = Array.isArray(payload.features) ? payload.features : [];
  return features
    .filter((feature: Record<string, unknown>) => {
      const properties = (feature.properties ?? {}) as Record<string, unknown>;
      const current = properties.iscurrent;
      return current === undefined || String(current).toLowerCase() === 'true';
    })
    .map((feature: Record<string, unknown>) => {
      const properties = (feature.properties ?? {}) as Record<string, unknown>;
      const geometry = (feature.geometry ?? {}) as Record<string, unknown>;
      const coordinates = Array.isArray(geometry.coordinates) ? geometry.coordinates : [0, 0];
      const severityData = (properties.severitydata ?? {}) as Record<string, unknown>;
      return {
        id: `${properties.eventid ?? ''}-${properties.episodeid ?? ''}`,
        name: String(properties.eventname ?? properties.name ?? 'Tropical cyclone'),
        lon: Number(coordinates[0]) || 0,
        lat: Number(coordinates[1]) || 0,
        severity: severityData.severitytext
          ? String(severityData.severitytext)
          : String(properties.alertlevel ?? ''),
        fromDate: properties.fromdate ? String(properties.fromdate) : undefined
      };
    });
}

export async function fetchRadarFrames(
  signal?: AbortSignal
): Promise<Array<{ host: string; path: string; time: number }>> {
  const response = await fetch(
    'https://api.rainviewer.com/public/weather-maps.json',
    { signal }
  );
  if (!response.ok) throw new Error('RADAR_FAILED');
  const payload = await response.json();
  const frames = payload.radar?.past ?? [];
  if (!frames.length) throw new Error('RADAR_EMPTY');
  return frames.map((frame: Record<string, unknown>) => ({
    host: String(payload.host),
    path: String(frame.path),
    time: Number(frame.time)
  }));
}
