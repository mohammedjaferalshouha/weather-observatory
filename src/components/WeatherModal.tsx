import { useEffect } from 'react';
import {
  FiActivity,
  FiCloud,
  FiCompass,
  FiDroplet,
  FiEye,
  FiSun,
  FiSunrise,
  FiSunset,
  FiThermometer,
  FiWind,
  FiX
} from 'react-icons/fi';
import { DailyForecast, HourlyForecast, Language, TemperatureUnit, TimeFormat, WindUnit } from '../types';
import { getWeatherDescription, translations } from '../constants';
import { ResolvedForecastDay } from '../utils/forecastOutlook';
import WeatherIcon from './WeatherIcon';

interface Props {
  day: DailyForecast | null;
  resolvedDay?: ResolvedForecastDay | null;
  hour: HourlyForecast | null;
  daily?: DailyForecast[];
  language: Language;
  temperatureUnit: TemperatureUnit;
  windUnit: WindUnit;
  timeFormat: TimeFormat;
  onClose: () => void;
}

const temp = (value: number, unit: TemperatureUnit) =>
  Math.round(unit === 'f' ? (value * 9) / 5 + 32 : value);

const wind = (value: number, unit: WindUnit) =>
  Math.round(unit === 'mph' ? value * 0.621371 : value);

const parseWallClock = (isoLocal: string) => {
  const date = isoLocal.slice(0, 10);
  const hour = Number(isoLocal.slice(11, 13)) || 0;
  const minute = Number(isoLocal.slice(14, 16)) || 0;
  return { date, hour, minute, totalMinutes: hour * 60 + minute };
};

const formatWallTime = (
  hour: number,
  minute: number,
  timeFormat: TimeFormat,
  language: Language,
  includeMinutes: boolean
): string => {
  const minPart = includeMinutes ? `:${String(minute).padStart(2, '0')}` : '';
  if (timeFormat === '24') {
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  }
  const h12 = hour % 12 || 12;
  const suffix = language === 'ar' ? (hour < 12 ? 'ص' : 'م') : (hour < 12 ? 'AM' : 'PM');
  return `${h12}${minPart} ${suffix}`;
};

const formatUtcDate = (dateStr: string, language: Language, options: Intl.DateTimeFormatOptions): string => {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  const utcMidday = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0));
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-JO' : 'en-US', {
    ...options,
    timeZone: 'UTC'
  }).format(utcMidday);
};

const windCompass = (deg: number, language: Language): string => {
  const dirsAr = ['شمال', 'شمال شرق', 'شرق', 'جنوب شرق', 'جنوب', 'جنوب غرب', 'غرب', 'شمال غرب'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return (language === 'ar' ? dirsAr : dirsEn)[Math.round(((deg % 360) / 45)) % 8];
};

const uvLevel = (value: number, language: Language): string => {
  if (value < 3) return language === 'ar' ? 'منخفض' : 'Low';
  if (value < 6) return language === 'ar' ? 'متوسط' : 'Moderate';
  if (value < 8) return language === 'ar' ? 'مرتفع' : 'High';
  if (value < 11) return language === 'ar' ? 'مرتفع جداً' : 'Very high';
  return language === 'ar' ? 'شديد' : 'Extreme';
};

export default function WeatherModal({
  day,
  resolvedDay,
  hour,
  daily = [],
  language,
  temperatureUnit,
  windUnit,
  timeFormat,
  onClose
}: Props) {
  useEffect(() => {
    if (!day && !hour) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [day, hour, onClose]);

  if (!day && !hour) return null;

  const t = translations[language];
  const pctSign = language === 'ar' ? '٪' : '%';
  const mmUnit = language === 'ar' ? 'ملم' : 'mm';
  const windUnitLabel = windUnit === 'kmh'
    ? (language === 'ar' ? 'كم/س' : 'km/h')
    : (language === 'ar' ? 'ميل/س' : 'mph');
  const kmUnit = language === 'ar' ? 'كم' : 'km';
  const hpaUnit = language === 'ar' ? 'هكتوباسكال' : 'hPa';

  const isHourDaytime = (isoTime: string, fallbackDay?: DailyForecast | null): boolean => {
    const parsed = parseWallClock(isoTime);
    const matchingDay = fallbackDay?.date === parsed.date
      ? fallbackDay
      : daily.find((item) => item.date === parsed.date);
    if (matchingDay?.sunrise && matchingDay?.sunset) {
      const sr = parseWallClock(matchingDay.sunrise).totalMinutes;
      const ss = parseWallClock(matchingDay.sunset).totalMinutes;
      return parsed.totalMinutes >= sr && parsed.totalMinutes < ss;
    }
    return parsed.hour >= 6 && parsed.hour < 18;
  };

  // Single-hour focused rich modal
  if (hour && !day) {
    const parsed = parseWallClock(hour.time);
    const daytime = isHourDaytime(hour.time);
    const hourTitle = formatWallTime(parsed.hour, 0, timeFormat, language, false);
    const dateSubtitle = formatUtcDate(parsed.date, language, {
      weekday: 'long',
      day: 'numeric',
      month: 'long'
    });
    const metrics = [
      {
        icon: <FiThermometer />,
        label: t.feels,
        value: `${temp(hour.apparent_temperature, temperatureUnit)}°`
      },
      {
        icon: <FiDroplet />,
        label: language === 'ar' ? 'الأمطار' : 'Precipitation',
        value: `${Math.round(hour.precipitation_probability)}${pctSign}`,
        sub: `${hour.precipitation.toFixed(1)} ${mmUnit}`
      },
      {
        icon: <FiWind />,
        label: t.wind,
        value: `${wind(hour.windspeed_10m, windUnit)} ${windUnitLabel}`,
        sub: `${t.gusts} ${wind(hour.windgusts_10m, windUnit)} ${windUnitLabel}`
      },
      {
        icon: <FiCompass />,
        label: language === 'ar' ? 'اتجاه الرياح' : 'Wind direction',
        value: windCompass(hour.winddirection_10m, language),
        sub: `${Math.round(hour.winddirection_10m)}°`
      },
      {
        icon: <FiDroplet />,
        label: t.humidity,
        value: `${Math.round(hour.relativehumidity_2m)}${pctSign}`
      },
      {
        icon: <FiCloud />,
        label: t.clouds,
        value: `${Math.round(hour.cloudcover)}${pctSign}`
      },
      {
        icon: <FiActivity />,
        label: t.pressure,
        value: `${Math.round(hour.pressure_msl)} ${hpaUnit}`
      },
      {
        icon: <FiEye />,
        label: t.visibility,
        value: `${((hour.visibility || 0) / 1000).toFixed(1)} ${kmUnit}`
      },
      {
        icon: <FiSun />,
        label: t.uv,
        value: hour.uv_index.toFixed(1),
        sub: uvLevel(hour.uv_index, language)
      }
    ];

    return (
      <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
        <section
          className="weather-modal weather-modal-hour"
          role="dialog"
          aria-modal="true"
          aria-label={t.hourlyDetails}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <header>
            <div>
              <span>{dateSubtitle}</span>
              <h2>{hourTitle}</h2>
            </div>
            <button type="button" onClick={onClose} aria-label={t.close}><FiX /></button>
          </header>

          <div className="modal-hour-body">
            <div className="modal-hour-hero">
              <WeatherIcon code={hour.weathercode} isDay={daytime} />
              <div>
                <strong>{temp(hour.temperature_2m, temperatureUnit)}°</strong>
                <p>{getWeatherDescription(hour.weathercode, language)}</p>
              </div>
              <span className="modal-daytime-pill">
                {daytime
                  ? (language === 'ar' ? 'نهاراً' : 'Daytime')
                  : (language === 'ar' ? 'ليلاً' : 'Nighttime')}
              </span>
            </div>

            <div className="modal-hour-grid">
              {metrics.map((item) => (
                <article key={item.label}>
                  <span>{item.icon} {item.label}</span>
                  <strong>{item.value}</strong>
                  {item.sub && <small>{item.sub}</small>}
                </article>
              ))}
            </div>
          </div>
        </section>
      </div>
    );
  }

  // Full-day rich modal (Daily Summary + accurate 24-hour breakdown)
  const hours = day!.hourly;
  const dayHigh = resolvedDay?.maximum ?? day!.temperature_2m_max;
  const dayLow = resolvedDay?.minimum ?? day!.temperature_2m_min;
  const dayRainMm = resolvedDay?.precipitation ?? day!.precipitation_sum;
  const dayRainProb = resolvedDay?.precipitationProbability ?? day!.precipitation_probability_max;
  const dayWindMax = resolvedDay?.maximumWind ?? day!.windspeed_10m_max;
  const sunriseParts = day!.sunrise ? parseWallClock(day!.sunrise) : null;
  const sunsetParts = day!.sunset ? parseWallClock(day!.sunset) : null;
  const daylightHours = day!.daylight_duration ? Math.floor(day!.daylight_duration / 3600) : null;
  const daylightMins = day!.daylight_duration ? Math.round((day!.daylight_duration % 3600) / 60) : null;

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="weather-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t.hourlyDetails}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span>{t.hourlyDetails}</span>
            <h2>
              {formatUtcDate(day!.date, language, {
                weekday: 'long',
                day: 'numeric',
                month: 'long'
              })}
            </h2>
          </div>
          <button type="button" onClick={onClose} aria-label={t.close}><FiX /></button>
        </header>

        <div className="modal-day-summary">
          <div>
            <small>{t.high} / {t.low}</small>
            <strong>{temp(dayHigh, temperatureUnit)}° / {temp(dayLow, temperatureUnit)}°</strong>
          </div>
          <div>
            <small>{t.rain}</small>
            <strong>{Math.round(dayRainProb)}{pctSign} · {dayRainMm.toFixed(1)} {mmUnit}</strong>
          </div>
          <div>
            <small>{t.wind}</small>
            <strong>{wind(dayWindMax, windUnit)} {windUnitLabel}</strong>
          </div>
          {sunriseParts && sunsetParts && (
            <div>
              <small><FiSunrise /> {t.sunrise} · <FiSunset /> {t.sunset}</small>
              <strong>
                {formatWallTime(sunriseParts.hour, sunriseParts.minute, timeFormat, language, true)}
                {' · '}
                {formatWallTime(sunsetParts.hour, sunsetParts.minute, timeFormat, language, true)}
              </strong>
              {daylightHours !== null && daylightMins !== null && (
                <em>
                  {language === 'ar'
                    ? `النهار: ${daylightHours} س ${daylightMins} د`
                    : `Daylight: ${daylightHours}h ${daylightMins}m`}
                </em>
              )}
            </div>
          )}
          <div>
            <small>{t.uv}</small>
            <strong>{day!.uv_index_max.toFixed(1)} · {uvLevel(day!.uv_index_max, language)}</strong>
          </div>
        </div>

        <div className="modal-hours">
          {hours.map((item) => {
            const parsed = parseWallClock(item.time);
            const daytime = isHourDaytime(item.time, day);
            return (
              <article key={item.time} className={daytime ? 'is-day' : 'is-night'}>
                <time>{formatWallTime(parsed.hour, 0, timeFormat, language, false)}</time>
                <WeatherIcon code={item.weathercode} isDay={daytime} />
                <strong>{temp(item.temperature_2m, temperatureUnit)}°</strong>
                <p>{getWeatherDescription(item.weathercode, language)}</p>
                <div className="modal-hour-meta">
                  <span>
                    <FiDroplet /> {Math.round(item.precipitation_probability)}{pctSign}
                    {item.precipitation >= 0.1 ? ` · ${item.precipitation.toFixed(1)}` : ''}
                  </span>
                  <span>
                    <FiWind /> {wind(item.windspeed_10m, windUnit)} {windUnitLabel}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
