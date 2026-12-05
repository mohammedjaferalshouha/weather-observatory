import { useMemo, useRef, useState } from 'react';
import { FiChevronLeft, FiChevronRight, FiDroplet, FiSunrise, FiSunset, FiWind } from 'react-icons/fi';
import { DailyForecast, HourlyForecast, Language, TemperatureUnit, TimeFormat, WindUnit } from '../types';
import WeatherIcon from './WeatherIcon';

interface Props {
  data: HourlyForecast[];
  daily?: DailyForecast[];
  currentTime?: string;
  language: Language;
  temperatureUnit: TemperatureUnit;
  windUnit: WindUnit;
  timeFormat: TimeFormat;
  onSelect: (hour: HourlyForecast) => void;
}

type TimelineItem =
  | { kind: 'hour'; key: string; hour: HourlyForecast; index: number; isDay: boolean; isMidnight: boolean; dayLabel?: string }
  | { kind: 'sun'; key: string; sunType: 'sunrise' | 'sunset'; timeLabel: string };

const convertTemp = (value: number, unit: TemperatureUnit) =>
  unit === 'f' ? (value * 9) / 5 + 32 : value;

const convertWind = (value: number, unit: WindUnit) =>
  unit === 'mph' ? value * 0.621371 : value;

/** Parse Open-Meteo target-city wall-clock timestamp "YYYY-MM-DDTHH:MM" without browser timezone distortion. */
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

const formatUtcWeekday = (dateStr: string, language: Language): string => {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcMidday = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0));
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-JO' : 'en-US', {
    weekday: 'short',
    timeZone: 'UTC'
  }).format(utcMidday);
};

export default function HourlyChart({
  data,
  daily = [],
  currentTime,
  language,
  temperatureUnit,
  windUnit,
  timeFormat,
  onSelect
}: Props) {
  const [spanHours, setSpanHours] = useState<24 | 48>(24);
  const stripRef = useRef<HTMLDivElement>(null);

  const pctSign = language === 'ar' ? '٪' : '%';
  const mmUnit = language === 'ar' ? 'ملم' : 'mm';
  const windUnitLabel = windUnit === 'kmh'
    ? (language === 'ar' ? 'كم/س' : 'km/h')
    : (language === 'ar' ? 'ميل/س' : 'mph');

  // Map each YYYY-MM-DD to its real astronomical sunrise & sunset in local minutes
  const sunByDate = useMemo(() => {
    const map = new Map<string, { sunriseMin: number; sunsetMin: number; sunriseStr: string; sunsetStr: string }>();
    daily.forEach((day) => {
      if (!day.sunrise || !day.sunset) return;
      const sr = parseWallClock(day.sunrise);
      const ss = parseWallClock(day.sunset);
      map.set(day.date, {
        sunriseMin: sr.totalMinutes,
        sunsetMin: ss.totalMinutes,
        sunriseStr: formatWallTime(sr.hour, sr.minute, timeFormat, language, true),
        sunsetStr: formatWallTime(ss.hour, ss.minute, timeFormat, language, true)
      });
    });
    return map;
  }, [daily, language, timeFormat]);

  // Slice target-city future hours purely using target-city wall-clock string comparison (zero timezone shift!)
  const nextHours = useMemo(() => {
    if (!data.length) return [];
    let startIndex = 0;
    if (currentTime) {
      const targetHourPrefix = currentTime.slice(0, 13);
      const found = data.findIndex((hour) => hour.time.slice(0, 13) >= targetHourPrefix);
      startIndex = found >= 0 ? found : 0;
    }
    return data.slice(startIndex, startIndex + spanHours);
  }, [currentTime, data, spanHours]);

  // Compute min/max temperatures across visible span for subtle relative bar visualization
  const tempBounds = useMemo(() => {
    if (!nextHours.length) return { min: 0, max: 1 };
    const values = nextHours.map((h) => convertTemp(h.temperature_2m, temperatureUnit));
    return {
      min: Math.min(...values),
      max: Math.max(...values)
    };
  }, [nextHours, temperatureUnit]);

  // Build chronological timeline with real day/night icons, midnight day markers, and sunrise/sunset cards
  const timelineItems = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [];
    const firstDate = nextHours[0]?.time.slice(0, 10) ?? '';
    const tomorrowDate = daily[1]?.date ?? '';

    nextHours.forEach((hour, index) => {
      const parsed = parseWallClock(hour.time);
      const sun = sunByDate.get(parsed.date);
      const isDay = sun
        ? parsed.totalMinutes >= sun.sunriseMin && parsed.totalMinutes < sun.sunsetMin
        : parsed.hour >= 6 && parsed.hour < 18;
      const isMidnight = index > 0 && parsed.hour === 0;
      const dayLabel = isMidnight
        ? (parsed.date === tomorrowDate
            ? (language === 'ar' ? 'غداً' : 'Tomorrow')
            : parsed.date !== firstDate
              ? formatUtcWeekday(parsed.date, language)
              : undefined)
        : undefined;

      items.push({
        kind: 'hour',
        key: hour.time,
        hour,
        index,
        isDay,
        isMidnight,
        dayLabel
      });

      // Insert sunrise or sunset marker right between this hour and the next hour if it falls inside [H:00, H+1:00)
      if (sun && index < nextHours.length - 1) {
        const slotStart = parsed.totalMinutes;
        const slotEnd = slotStart + 60;
        if (sun.sunriseMin >= slotStart && sun.sunriseMin < slotEnd) {
          items.push({
            kind: 'sun',
            key: `sunrise-${parsed.date}`,
            sunType: 'sunrise',
            timeLabel: sun.sunriseStr
          });
        }
        if (sun.sunsetMin >= slotStart && sun.sunsetMin < slotEnd) {
          items.push({
            kind: 'sun',
            key: `sunset-${parsed.date}`,
            sunType: 'sunset',
            timeLabel: sun.sunsetStr
          });
        }
      }
    });
    return items;
  }, [daily, language, nextHours, sunByDate]);

  const scrollStrip = (dir: 'prev' | 'next') => {
    const el = stripRef.current;
    if (!el) return;
    const isRtl = language === 'ar';
    const delta = Math.max(260, el.clientWidth * 0.65);
    const sign = dir === 'next' ? (isRtl ? -1 : 1) : (isRtl ? 1 : -1);
    el.scrollBy({ left: sign * delta, behavior: 'smooth' });
  };

  const tempRange = Math.max(1, tempBounds.max - tempBounds.min);

  return (
    <div className="hourly-shell">
      <div className="hourly-toolbar">
        <div className="hourly-span-switch" role="group" aria-label={language === 'ar' ? 'عدد الساعات' : 'Hour range'}>
          <button
            type="button"
            className={spanHours === 24 ? 'active' : ''}
            onClick={() => setSpanHours(24)}
          >
            {language === 'ar' ? '٢٤ ساعة' : '24 hours'}
          </button>
          <button
            type="button"
            className={spanHours === 48 ? 'active' : ''}
            onClick={() => setSpanHours(48)}
          >
            {language === 'ar' ? '٤٨ ساعة' : '48 hours'}
          </button>
        </div>

        <span className="hourly-hint">
          {language === 'ar' ? 'اضغط على أي ساعة للتفاصيل الكاملة' : 'Tap any hour for full details'}
        </span>

        <div className="hourly-nav-buttons">
          <button
            type="button"
            onClick={() => scrollStrip('prev')}
            aria-label={language === 'ar' ? 'السابق' : 'Previous hours'}
          >
            {language === 'ar' ? <FiChevronRight /> : <FiChevronLeft />}
          </button>
          <button
            type="button"
            onClick={() => scrollStrip('next')}
            aria-label={language === 'ar' ? 'التالي' : 'Next hours'}
          >
            {language === 'ar' ? <FiChevronLeft /> : <FiChevronRight />}
          </button>
        </div>
      </div>

      <div className="hourly-strip" ref={stripRef}>
        {timelineItems.map((item) => {
          if (item.kind === 'sun') {
            return (
              <div key={item.key} className={`hour-sun-card ${item.sunType}`} aria-label={item.sunType}>
                <time>{item.timeLabel}</time>
                <span className="sun-event-icon">
                  {item.sunType === 'sunrise' ? <FiSunrise /> : <FiSunset />}
                </span>
                <strong>
                  {item.sunType === 'sunrise'
                    ? (language === 'ar' ? 'الشروق' : 'Sunrise')
                    : (language === 'ar' ? 'الغروب' : 'Sunset')}
                </strong>
              </div>
            );
          }

          const { hour, index, isDay, isMidnight, dayLabel } = item;
          const parsed = parseWallClock(hour.time);
          const tempVal = convertTemp(hour.temperature_2m, temperatureUnit);
          const tempPosPct = Math.round(((tempVal - tempBounds.min) / tempRange) * 100);
          const rainProb = Math.round(hour.precipitation_probability);
          const rainMm = hour.precipitation;
          const windVal = Math.round(convertWind(hour.windspeed_10m, windUnit));
          const windDir = Number.isFinite(hour.winddirection_10m) ? hour.winddirection_10m : null;

          return (
            <button
              type="button"
              className={`hour-card ${index === 0 ? 'is-now' : ''} ${isMidnight ? 'is-midnight' : ''}`}
              key={item.key}
              onClick={() => onSelect(hour)}
            >
              {dayLabel && <span className="hour-day-badge">{dayLabel}</span>}
              <time>
                {index === 0
                  ? (language === 'ar' ? 'الآن' : 'Now')
                  : formatWallTime(parsed.hour, 0, timeFormat, language, false)}
              </time>
              <WeatherIcon code={hour.weathercode} isDay={isDay} />
              <strong>{Math.round(tempVal)}°</strong>

              {/* Subtle relative thermal indicator across visible hours */}
              <div className="hour-temp-track" aria-hidden="true">
                <i style={{ width: `${Math.max(14, tempPosPct)}%` }} />
              </div>

              <div className={`rain-probability ${rainProb >= 30 || rainMm >= 0.2 ? 'wet' : ''}`}>
                <FiDroplet />
                <span>{rainProb}{pctSign}</span>
                {rainMm >= 0.1 && (
                  <em className="hour-rain-mm">
                    {rainMm >= 10 ? rainMm.toFixed(0) : rainMm.toFixed(1)} {mmUnit}
                  </em>
                )}
              </div>

              <span className="hour-wind">
                {windDir !== null ? (
                  <i
                    className="hour-wind-arrow"
                    style={{ transform: `rotate(${Math.round((windDir + 180) % 360)}deg)` }}
                    aria-hidden="true"
                  >
                    ↑
                  </i>
                ) : (
                  <FiWind />
                )}
                <span>{windVal} {windUnitLabel}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
