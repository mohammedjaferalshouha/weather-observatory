import {
  Language,
  TropicalCycloneFeature,
  WeatherMapField,
  WeatherMapPoint
} from '../types';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const AIR_QUALITY_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const READING_CACHE_TTL = 8 * 60 * 1000;
const readingCache = new Map<string, { expiresAt: number; point: WeatherMapPoint }>();

export interface RadarFrame {
  host: string;
  path: string;
  time: number;
  kind: 'past' | 'nowcast';
  prevPath?: string;
  step?: number;
}

const ptypeLabel = (code: number, language: Language) => {
  if (code === 0) return language === 'ar' ? 'لا يوجد هطول' : 'No precipitation';
  if (code === 1) return language === 'ar' ? 'مطر' : 'Rain';
  if (code === 2) return language === 'ar' ? 'ثلج' : 'Snow';
  if (code === 3) return language === 'ar' ? 'مطر مخلوط بثلج' : 'Rain / snow mix';
  if (code === 4) return language === 'ar' ? 'مطر متجمد' : 'Freezing rain';
  if (code === 5) return language === 'ar' ? 'حبيبات جليد / برد' : 'Ice pellets / hail';
  return language === 'ar' ? 'هطول' : 'Precipitation';
};

const wmoToPtypeCode = (wmo: number, precipMm: number): number => {
  if (precipMm <= 0.05 && wmo < 50) return 0;
  if ([56, 57, 66, 67].includes(wmo)) return 4;
  if ([71, 73, 75, 77, 85, 86].includes(wmo)) return 2;
  if ([96, 99].includes(wmo)) return 5;
  if (wmo >= 51 || precipMm > 0.05) return 1;
  return 0;
};

export const formatFieldReading = (
  field: WeatherMapField,
  value: number,
  language: Language,
  direction?: number,
  aodValue?: number | null,
  pressureTendency3h?: number | null
) => {
  if (field === 'temperature' || field === 'temp850') {
    return `${Math.round(value)}°`;
  }
  if (field === 'precipitation') {
    return `${value.toFixed(value < 1 ? 1 : 0)} ${language === 'ar' ? 'ملم خلال 6 ساعات' : 'mm in 6 h'}`;
  }
  if (field === 'clouds' || field === 'humidity') return `${Math.round(value)}٪`;
  if (field === 'wind' || field === 'jet250') {
    const directions = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];
    const arrow = direction === undefined ? '' : `${directions[Math.round(((direction + 180) % 360) / 45) % 8]} `;
    const kmh = Math.round(value * 1.852);
    return language === 'ar'
      ? `${arrow}${Math.round(value)} عقدة (${kmh} كم/س)`
      : `${arrow}${Math.round(value)} kn (${kmh} km/h)`;
  }
  if (field === 'gusts') {
    const kmh = Math.round(value * 1.852);
    return language === 'ar'
      ? `${Math.round(value)} عقدة (${kmh} كم/س)`
      : `${Math.round(value)} kn (${kmh} km/h)`;
  }
  if (field === 'pressure') {
    const base = `${Math.round(value)} ${language === 'ar' ? 'هكتوباسكال' : 'hPa'}`;
    if (typeof pressureTendency3h === 'number' && Number.isFinite(pressureTendency3h)) {
      if (Math.abs(pressureTendency3h) < 0.3) {
        return language === 'ar'
          ? `${base} (مستقر · 3 س)`
          : `${base} (steady · 3h)`;
      }
      const absVal = Math.abs(pressureTendency3h).toFixed(1);
      if (pressureTendency3h < 0) {
        return language === 'ar'
          ? `${base} (↓ −${absVal} / 3 س)`
          : `${base} (↓ −${absVal} / 3h)`;
      }
      return language === 'ar'
        ? `${base} (↑ +${absVal} / 3 س)`
        : `${base} (↑ +${absVal} / 3h)`;
    }
    return base;
  }
  if (field === 'z500') {
    const dam = Math.round(value / 10);
    return language === 'ar' ? `${dam} ديكامتر (${Math.round(value)} م)` : `${dam} dam (${Math.round(value)} m)`;
  }
  if (field === 'fog') {
    if (value < 1000) return `${Math.round(value)} ${language === 'ar' ? 'متر' : 'm'}`;
    return `${(value / 1000).toFixed(1)} ${language === 'ar' ? 'كم' : 'km'}`;
  }
  if (field === 'ptype') {
    return ptypeLabel(Math.round(value), language);
  }
  if (field === 'uv') return value <= 0.05 ? (language === 'ar' ? '0.0 (ليل)' : '0.0 (night)') : value.toFixed(1);
  if (field === 'dust' || field === 'aerosol') {
    const aodPart = typeof aodValue === 'number' && Number.isFinite(aodValue)
      ? `AOD ${aodValue.toFixed(2)}`
      : '';
    const ugPart = Number.isFinite(value)
      ? `${Math.round(value)} ${language === 'ar' ? 'ميكروغرام/م³' : 'µg/m³'}`
      : '';
    return [aodPart, ugPart].filter(Boolean).join(' · ') || '—';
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
 * Supports the full 10-day forecast horizon, hourly cloud-adjusted UV (0 at night),
 * upper-air levels (850/500/250 hPa), gusts, visibility/fog, and precipitation type.
 */
export async function fetchWeatherMapReading(
  coordinates: { lat: number; lon: number },
  field: WeatherMapField,
  language: Language,
  forecastHour = 0,
  signal?: AbortSignal,
  validTime?: string,
  mapModel = 'dwd',
  sampledGridValue?: number | null,
  sampledTendency3h?: number | null
): Promise<WeatherMapPoint | null> {
  if (field === 'none') return null;

  // For AOD/categorical/upper-air fields, if the map shader already gave us an exact value and
  // we're beyond air-quality horizon, we still try Open-Meteo and fall back cleanly to sampledGridValue.
  const cacheKey = [
    coordinates.lat.toFixed(3),
    coordinates.lon.toFixed(3),
    field,
    language,
    forecastHour,
    validTime ?? '',
    mapModel,
    sampledGridValue !== undefined && sampledGridValue !== null ? sampledGridValue.toFixed(2) : '',
    sampledTendency3h !== undefined && sampledTendency3h !== null ? sampledTendency3h.toFixed(1) : ''
  ].join('|');
  const cached = readingCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.point;

  let value = Number.NaN;
  let direction: number | undefined;
  let tendency3h: number | null = typeof sampledTendency3h === 'number' && Number.isFinite(sampledTendency3h)
    ? sampledTendency3h
    : null;
  let usedGridFallback = false;

  const targetIso = validTime ?? new Date(Date.now() + forecastHour * 3600000).toISOString();
  const target = targetIso.slice(0, 13);
  const airQuality = field === 'dust' || field === 'aerosol';
  const variables: Record<Exclude<WeatherMapField, 'none'>, string> = {
    temperature: 'temperature_2m',
    precipitation: 'precipitation',
    clouds: 'cloud_cover',
    wind: 'wind_speed_10m,wind_direction_10m',
    gusts: 'wind_gusts_10m',
    humidity: 'relative_humidity_2m',
    pressure: 'pressure_msl',
    uv: 'uv_index',
    dust: 'dust',
    aerosol: 'dust',
    ptype: 'weather_code,precipitation',
    fog: 'visibility',
    temp850: 'temperature_850hPa',
    z500: 'geopotential_height_500hPa',
    jet250: 'wind_speed_250hPa,wind_direction_250hPa'
  };

  try {
    const url = new URL(airQuality ? AIR_QUALITY_URL : FORECAST_URL);
    url.searchParams.set('latitude', coordinates.lat.toFixed(3));
    url.searchParams.set('longitude', coordinates.lon.toFixed(3));
    url.searchParams.set('hourly', variables[field]);
    url.searchParams.set('forecast_days', airQuality ? '5' : '11');
    if (field === 'pressure') url.searchParams.set('past_days', '1');
    url.searchParams.set('timezone', 'UTC');
    if (!airQuality && field !== 'uv' && field !== 'fog') {
      const omModel =
        mapModel === 'dwd' || mapModel === 'blend'
          ? 'best_match'
          : mapModel === 'ecmwf'
            ? 'ecmwf_ifs025'
            : mapModel === 'gfs'
              ? 'gfs_seamless'
              : mapModel === 'icon'
                ? 'icon_seamless'
                : mapModel;
      if (omModel !== 'best_match') url.searchParams.set('models', omModel);
    }
    if (!airQuality) url.searchParams.set('wind_speed_unit', 'kn');

    const payload = await fetchJson(url, signal);
    const times: string[] = payload.hourly?.time ?? [];
    let index = times.findIndex((time) => time.startsWith(target));
    if (index < 0 && times.length) {
      const targetMs = Date.parse(targetIso);
      let bestGap = Infinity;
      times.forEach((t, i) => {
        const g = Math.abs(Date.parse(`${t}Z`) - targetMs);
        if (g < bestGap) {
          bestGap = g;
          index = i;
        }
      });
      if (bestGap > 6 * 3600000) index = -1;
    }
    if (index < 0) throw new Error('MAP_READING_EMPTY');

    const series = (name: string): Array<number | null> => payload.hourly?.[name] ?? [];
    const pick = (name: string) => {
      const data = series(name)[index];
      if (typeof data !== 'number' || !Number.isFinite(data)) throw new Error('MAP_READING_EMPTY');
      return data;
    };

    if (field === 'precipitation') {
      const start = Math.max(0, index - 5);
      value = series('precipitation')
        .slice(start, index + 1)
        .reduce<number>((sum, item) => sum + (typeof item === 'number' ? item : 0), 0);
    } else if (field === 'uv') {
      // Hourly cloud-adjusted UV index (0 at night), matching the hourly UV map layer.
      value = Math.max(0, pick('uv_index'));
    } else if (field === 'wind') {
      value = pick('wind_speed_10m');
      direction = pick('wind_direction_10m');
    } else if (field === 'jet250') {
      value = pick('wind_speed_250hPa');
      direction = pick('wind_direction_250hPa');
    } else if (field === 'ptype') {
      const wmo = pick('weather_code');
      const precip = series('precipitation')[index] ?? 0;
      value = typeof sampledGridValue === 'number' && sampledGridValue > 0
        ? sampledGridValue
        : wmoToPtypeCode(wmo, typeof precip === 'number' ? precip : 0);
    } else if (field === 'pressure') {
      value = pick('pressure_msl');
      const pSeries = series('pressure_msl');
      if (index >= 3) {
        const prev3 = pSeries[index - 3];
        if (typeof prev3 === 'number' && Number.isFinite(prev3)) {
          tendency3h = value - prev3;
        }
      }
    } else {
      value = pick(variables[field]);
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    if (typeof sampledGridValue === 'number' && Number.isFinite(sampledGridValue)) {
      usedGridFallback = true;
      value = field === 'dust' || field === 'aerosol' ? Number.NaN : sampledGridValue;
    } else {
      throw err;
    }
  }

  const aodForLabel =
    field === 'dust' || field === 'aerosol' ? sampledGridValue : undefined;
  const numericValue = Number.isFinite(value) ? value : (sampledGridValue ?? 0);

  const point: WeatherMapPoint = {
    lat: coordinates.lat,
    lon: coordinates.lon,
    value: numericValue,
    direction,
    label: formatFieldReading(
      field,
      usedGridFallback && (field === 'dust' || field === 'aerosol') ? Number.NaN : value,
      language,
      direction,
      aodForLabel,
      field === 'pressure' ? tendency3h : undefined
    ),
    color: ''
  };
  readingCache.set(cacheKey, {
    expiresAt: Date.now() + READING_CACHE_TTL,
    point
  });
  if (readingCache.size > 64) {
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

/**
 * Fetches RainViewer past radar frames (last 8 frames = 80 min, keeping tile load well under
 * the 100 req/min/IP free tier limit) and appends 6 free client-side optical-flow advection
 * nowcast frames (+10..+60 min) computed from the two newest past frames.
 */
export async function fetchRadarFrames(signal?: AbortSignal): Promise<RadarFrame[]> {
  const response = await fetch('https://api.rainviewer.com/public/weather-maps.json', { signal });
  if (!response.ok) throw new Error('RADAR_FAILED');
  const payload = await response.json();
  const rawPast = Array.isArray(payload.radar?.past) ? payload.radar.past : [];
  if (!rawPast.length) throw new Error('RADAR_EMPTY');

  const host = String(payload.host);
  const past: RadarFrame[] = rawPast.slice(-8).map((frame: Record<string, unknown>) => ({
    host,
    path: String(frame.path),
    time: Number(frame.time),
    kind: 'past'
  }));

  const nowcast: RadarFrame[] = [];
  if (past.length >= 2) {
    const prev = past[past.length - 2];
    const curr = past[past.length - 1];
    const stepSec = Math.max(300, Math.min(900, curr.time - prev.time || 600));
    for (let step = 1; step <= 6; step += 1) {
      nowcast.push({
        host,
        path: curr.path,
        prevPath: prev.path,
        step,
        time: curr.time + step * stepSec,
        kind: 'nowcast'
      });
    }
  }

  return [...past, ...nowcast];
}
