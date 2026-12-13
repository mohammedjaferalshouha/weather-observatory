import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  FiChevronDown,
  FiClipboard,
  FiActivity,
  FiCloud,
  FiCompass,
  FiDownload,
  FiDroplet,
  FiEye,
  FiGlobe,
  FiHeart,
  FiLayers,
  FiMap,
  FiMapPin,
  FiMenu,
  FiRefreshCw,
  FiSettings,
  FiShare2,
  FiSun,
  FiSunrise,
  FiSunset,
  FiThermometer,
  FiWind,
  FiX
} from 'react-icons/fi';
import { WiCloudy, WiRaindrop, WiStrongWind } from 'react-icons/wi';
import HourlyChart from './components/HourlyChart';
import ModelChart from './components/ModelChart';
import SearchBar from './components/SearchBar';
import CountryFlag from './components/CountryFlag';
import WeatherIcon from './components/WeatherIcon';
import WeatherModal from './components/WeatherModal';
import WeatherScene from './components/WeatherScene';
import { formatDaysCount, getWeatherDescription, getWeatherTheme, resolveWeatherAtmosphere, translations, weatherModels } from './constants';
import { fetchVisualCrossingData } from './services/visualCrossingService';
import { fetchWeatherApiComData } from './services/weatherApiComService';
import { fetchWeatherData, reverseGeocode } from './services/weatherService';
import { buildForecastOutlook, resolveForecastDay } from './utils/forecastOutlook';
import {
  CombinedWeatherData,
  ComparisonRange,
  Coordinates,
  DailyForecast,
  ForecastSource,
  HourlyForecast,
  TemperatureUnit,
  UserSettings,
  WeatherData,
  WeatherModelKey,
  WindUnit
} from './types';

const WeatherMap = lazy(() => import('./components/WeatherMap'));

const DEFAULT_LOCATION: Coordinates = {
  lat: 31.9539,
  lon: 35.9106,
  name: 'عمّان',
  country: 'الأردن',
  countryCode: 'JO'
};

const DEFAULT_SETTINGS: UserSettings = {
  language: 'ar',
  temperature: 'c',
  wind: 'kmh',
  time: '12',
  reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
};

const isCompactViewport = () => window.matchMedia('(max-width: 780px)').matches;
const collapsedDayCount = () => 7;

const formatUtcDate = (
  dateStr: string,
  locale: string,
  options: Intl.DateTimeFormatOptions
) => {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(
    new Date(Date.UTC(year || 2026, (month || 1) - 1, day || 1, 12, 0, 0))
  );
};

const tempBarColor = (tempC: number): string => {
  if (tempC <= 0) return '#58b4ff';
  if (tempC <= 10) return '#64d8ff';
  if (tempC <= 19) return '#63f2bb';
  if (tempC <= 28) return '#ffba5a';
  if (tempC <= 35) return '#ff8552';
  return '#ff5c7a';
};

const uvRiskInfo = (uv: number, language: 'ar' | 'en') => {
  if (uv < 3) return { tier: 'low', label: language === 'ar' ? 'منخفض' : 'Low' };
  if (uv < 6) return { tier: 'moderate', label: language === 'ar' ? 'متوسط' : 'Moderate' };
  if (uv < 8) return { tier: 'high', label: language === 'ar' ? 'مرتفع' : 'High' };
  if (uv < 11) return { tier: 'very-high', label: language === 'ar' ? 'مرتفع جداً' : 'Very high' };
  return { tier: 'extreme', label: language === 'ar' ? 'شديد' : 'Extreme' };
};

const windCompassShort = (deg: number, language: 'ar' | 'en') => {
  const dirsAr = ['شمال', 'شمال شرق', 'شرق', 'جنوب شرق', 'جنوب', 'جنوب غرب', 'غرب', 'شمال غرب'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return (language === 'ar' ? dirsAr : dirsEn)[Math.round(((deg % 360) / 45)) % 8];
};

const cleanStoredLocation = (value: Coordinates): Coordinates => ({
  ...value,
  name: value.name?.split(/[،,]/)[0].trim()
});

const readStorage = <T,>(key: string, fallback: T): T => {
  try {
    const saved = localStorage.getItem(key);
    return saved ? JSON.parse(saved) : fallback;
  } catch {
    return fallback;
  }
};

const copyTextToClipboard = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    return copied;
  }
};

const toTemperature = (value: number, unit: TemperatureUnit) =>
  unit === 'f' ? (value * 9) / 5 + 32 : value;

const toWind = (value: number, unit: WindUnit) =>
  unit === 'mph' ? value * 0.621371 : value;

const uniqueLocations = (locations: Coordinates[]) => {
  const seen = new Set<string>();
  return locations.filter((location) => {
    const key = `${location.lat.toFixed(3)}:${location.lon.toFixed(3)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const averageValues = (values: Array<number | null>) => {
  const available = values.filter((value): value is number => value !== null);
  return available.length
    ? available.reduce((sum, value) => sum + value, 0) / available.length
    : null;
};

const averageModelField = (
  values: HourlyForecast['modelTemps'] | undefined,
  keys: WeatherModelKey[]
) => values
  ? averageValues(keys.map((key) => values[key]))
  : null;

const mostCommonModelValue = (
  values: HourlyForecast['modelTemps'] | undefined,
  keys: WeatherModelKey[]
) => {
  if (!values) return null;
  const counts = new Map<number, number>();
  keys.forEach((key) => {
    const value = values[key];
    if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
  });
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};

const applyHourlySource = (hour: HourlyForecast, requestedKeys: WeatherModelKey[]): HourlyForecast => {
  const participantKeys = requestedKeys.filter((key) => typeof hour.modelTemps?.[key] === 'number');
  if (!participantKeys.length) return hour;
  return {
    ...hour,
    temperature_2m: averageModelField(hour.modelTemps, participantKeys) ?? hour.temperature_2m,
    precipitation_probability:
      averageModelField(hour.modelPrecipitationProbabilities, participantKeys)
      ?? hour.precipitation_probability,
    precipitation:
      averageModelField(hour.modelPrecipitation, participantKeys)
      ?? hour.precipitation,
    weathercode:
      mostCommonModelValue(hour.modelWeatherCodes, participantKeys)
      ?? hour.weathercode,
    windspeed_10m:
      averageModelField(hour.modelWindSpeeds, participantKeys)
      ?? hour.windspeed_10m,
    relativehumidity_2m:
      averageModelField(hour.modelHumidity, participantKeys)
      ?? hour.relativehumidity_2m
  };
};

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function App() {
  const [weather, setWeather] = useState<CombinedWeatherData>({
    openMeteo: null,
    visualCrossing: null,
    weatherApiCom: null
  });
  const [location, setLocation] = useState<Coordinates>(() =>
    cleanStoredLocation(readStorage('weather:last-location', DEFAULT_LOCATION))
  );
  const [settings, setSettings] = useState<UserSettings>(() =>
    readStorage('weather:settings', DEFAULT_SETTINGS)
  );
  const [favorites, setFavorites] = useState<Coordinates[]>(() =>
    readStorage<Coordinates[]>('weather:favorites', []).map(cleanStoredLocation)
  );
  const [recent, setRecent] = useState<Coordinates[]>(() =>
    readStorage<Coordinates[]>('weather:recent', []).map(cleanStoredLocation)
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cached, setCached] = useState(false);
  const [visibleDayCount, setVisibleDayCount] = useState(collapsedDayCount);
  const [compactLayout, setCompactLayout] = useState(isCompactViewport);
  const [selectedDay, setSelectedDay] = useState<DailyForecast | null>(null);
  const [selectedHour, setSelectedHour] = useState<HourlyForecast | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [locating, setLocating] = useState(false);
  const [forecastSource, setForecastSource] = useState<ForecastSource>('blend');
  const [quickSourceOpen, setQuickSourceOpen] = useState(false);
  const [outlookDays, setOutlookDays] = useState<1 | 3 | 7>(7);
  const [outlookExpanded, setOutlookExpanded] = useState(false);
  const [clockTick, setClockTick] = useState(0);
  const [comparisonModels, setComparisonModels] = useState<WeatherModelKey[]>(() =>
    readStorage('weather:comparison-models', weatherModels.map((model) => model.key))
  );
  const [customBlendModels, setCustomBlendModels] = useState<WeatherModelKey[]>(() =>
    readStorage('weather:custom-blend-models', ['ecmwf', 'gfs', 'icon'])
  );
  const [comparisonRange, setComparisonRange] = useState<ComparisonRange>(() =>
    readStorage('weather:comparison-range', 'common')
  );
  const [mapActivated, setMapActivated] = useState(false);

  const language = settings.language;
  const t = translations[language];
  const locale = language === 'ar' ? 'ar-JO' : 'en-US';
  const languageRef = useRef(language);
  const quickSourceButtonRef = useRef<HTMLButtonElement>(null);
  languageRef.current = language;

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 2600);
  }, []);

  const loadLocation = useCallback(async (
    nextLocation: Coordinates,
    options: { preserveView?: boolean } = {}
  ) => {
    const preserveView = options.preserveView === true;
    if (!preserveView) setLoading(true);
    setError(null);
    setCached(false);
    if (!preserveView) setVisibleDayCount(collapsedDayCount());

    try {
      let resolvedLocation = cleanStoredLocation(nextLocation);
      try {
        let lookupLanguage = languageRef.current;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const resolved = await reverseGeocode(nextLocation, lookupLanguage);
          resolvedLocation = { ...resolved, source: nextLocation.source };
          if (lookupLanguage === languageRef.current) break;
          lookupLanguage = languageRef.current;
        }
      } catch {
        // Keep the name supplied by search if reverse geocoding is unavailable.
      }
      const [primary, visual, weatherApi] = await Promise.allSettled([
        fetchWeatherData(resolvedLocation),
        fetchVisualCrossingData(resolvedLocation),
        fetchWeatherApiComData(resolvedLocation)
      ]);

      if (primary.status !== 'fulfilled') throw new Error('PRIMARY_SOURCE_FAILED');

      const combined: CombinedWeatherData = {
        openMeteo: primary.value,
        visualCrossing: visual.status === 'fulfilled' ? visual.value : null,
        weatherApiCom: weatherApi.status === 'fulfilled' ? weatherApi.value : null
      };

      setWeather(combined);
      setLocation(resolvedLocation);
      setRecent((current) => uniqueLocations([resolvedLocation, ...current]).slice(0, 8));
      localStorage.setItem('weather:last-location', JSON.stringify(resolvedLocation));
      localStorage.setItem('weather:last-data', JSON.stringify({ location: resolvedLocation, data: primary.value }));
    } catch {
      if (preserveView) {
        setError(languageRef.current === 'ar'
          ? 'تعذر تحديث الطقس لموقعك، وبقيت البيانات الحالية ظاهرة'
          : 'Could not update weather for your location. Current data remains visible.');
        return;
      }
      const fallback = readStorage<{ location: Coordinates; data: WeatherData } | null>(
        'weather:last-data',
        null
      );
      if (fallback) {
        setLocation(fallback.location);
        setWeather({ openMeteo: fallback.data, visualCrossing: null, weatherApiCom: null });
        setCached(true);
      } else {
        setError(t.error);
      }
    } finally {
      if (!preserveView) setLoading(false);
      setLocating(false);
    }
  }, [language, t.error]);

  useEffect(() => {
    loadLocation(location);
    // The initial location is intentionally loaded once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
    localStorage.setItem('weather:settings', JSON.stringify(settings));
  }, [language, settings]);

  useEffect(() => {
    let active = true;
    reverseGeocode(location, language)
      .then((resolved) => {
        if (!active) return;
        const localized = { ...resolved, source: location.source };
        setLocation(localized);
        localStorage.setItem('weather:last-location', JSON.stringify(localized));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
    // Coordinates identify the place; this effect only localizes its label.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  useEffect(() => {
    localStorage.setItem('weather:favorites', JSON.stringify(favorites));
  }, [favorites]);

  useEffect(() => {
    localStorage.setItem('weather:recent', JSON.stringify(recent));
  }, [recent]);

  useEffect(() => {
    localStorage.setItem('weather:comparison-models', JSON.stringify(comparisonModels));
    localStorage.setItem('weather:custom-blend-models', JSON.stringify(customBlendModels));
    localStorage.setItem('weather:comparison-range', JSON.stringify(comparisonRange));
  }, [comparisonModels, comparisonRange, customBlendModels]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 780px)');
    const updateLayout = (event: MediaQueryListEvent | MediaQueryList) => {
      setCompactLayout(event.matches);
    };
    media.addEventListener('change', updateLayout);
    return () => media.removeEventListener('change', updateLayout);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClockTick((tick) => tick + 1), 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!quickSourceOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setQuickSourceOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      document.body.style.overflow = previousOverflow;
    };
  }, [quickSourceOpen]);

  useEffect(() => {
    if (!window.matchMedia('(hover: none) and (pointer: coarse)').matches) return;
    let timer = 0;
    const onScroll = () => {
      document.body.classList.add('is-scrolling');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => document.body.classList.remove('is-scrolling'), 140);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.clearTimeout(timer);
      document.body.classList.remove('is-scrolling');
    };
  }, []);

  useEffect(() => {
    const listener = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', listener);
    if ('serviceWorker' in navigator) {
      if (import.meta.env.PROD) {
        navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
      } else {
        navigator.serviceWorker.getRegistrations()
          .then((registrations) => Promise.all(
            registrations
              .filter((registration) => registration.scope.startsWith(window.location.origin))
              .map((registration) => registration.unregister())
          ))
          .catch(() => undefined);
        if ('caches' in window) {
          caches.keys()
            .then((keys) => Promise.all(
              keys.filter((key) => key.startsWith('weather-observatory-')).map((key) => caches.delete(key))
            ))
            .catch(() => undefined);
        }
      }
    }
    return () => window.removeEventListener('beforeinstallprompt', listener);
  }, []);

  const primary = weather.openMeteo;
  const current = primary?.current;
  const theme = current ? getWeatherTheme(current.weathercode, current.is_day) : 'clear';
  const hourlySourceKeys = useMemo<WeatherModelKey[]>(() => {
    const selected = weatherModels.find((model) => model.key === forecastSource);
    if (selected) return [selected.key];
    return forecastSource === 'custom'
      ? customBlendModels
      : weatherModels.map((model) => model.key);
  }, [customBlendModels, forecastSource]);
  const sourcedHourly = useMemo(
    () => primary?.allHourly.map((hour) => applyHourlySource(hour, hourlySourceKeys)) ?? [],
    [hourlySourceKeys, primary]
  );
  const hourlySourceModels = weatherModels.filter((model) => hourlySourceKeys.includes(model.key));
  const activeForecastModel = weatherModels.find((model) => model.key === forecastSource) ?? null;
  const selectedForecastKeys = forecastSource === 'blend'
    ? weatherModels.map((model) => model.key)
    : forecastSource === 'custom'
      ? customBlendModels
      : [forecastSource];
  const forecastSourceLabel = activeForecastModel
    ? activeForecastModel.label
    : forecastSource === 'custom'
      ? t.customBlend
      : t.blend;
  const currentHour = useMemo(() => {
    if (!primary) return null;
    const prefix = String(primary.current.time).slice(0, 13);
    const index = primary.allHourly.findIndex((hour) => hour.time.startsWith(prefix));
    return primary.allHourly[Math.max(0, index)];
  }, [primary]);
  const today = primary?.daily[0];
  const atmosphere = useMemo(
    () =>
      current
        ? resolveWeatherAtmosphere({
            code: current.weathercode,
            isDay: current.is_day,
            localTime: current.time,
            sunrise: today?.sunrise,
            sunset: today?.sunset,
            daylightDuration: today?.daylight_duration,
            cloudCover: current.cloudcover,
            windSpeed: current.windspeed_10m,
            windGusts: current.windgusts_10m,
            precipitation: current.precipitation,
            temperature: current.temperature_2m,
            apparentTemperature: current.apparent_temperature,
            humidity: current.relativehumidity_2m,
            visibility: currentHour?.visibility,
            dust: current.dust ?? null
          })
        : {
            period: 'day' as const,
            condition: 'clear' as const,
            thermal: 'mild' as const,
            windLevel: 'calm' as const,
            dustLevel: 'none' as const,
            frost: false,
            hail: false,
            cloudCover: 0,
            windSpeed: 0,
            windGusts: 0,
            precipitation: 0,
            temperature: 20,
            dust: 0,
            heavy: false
          },
    [current, currentHour, today]
  );
  const resolvedForecastDays = useMemo(
    () => primary?.daily.map((day) =>
      resolveForecastDay(
        day,
        primary.allHourly,
        hourlySourceKeys,
        weatherModels.map((model) => model.key)
      )
    ) ?? [],
    [hourlySourceKeys, primary]
  );
  const todayForecast = resolvedForecastDays[0];
  const todayForecastModels = weatherModels.filter((model) =>
    todayForecast?.participantKeys.includes(model.key)
  );

  const pctSign = language === 'ar' ? '٪' : '%';
  const tempUnitLabel = settings.temperature === 'c' ? '°م' : '°ف';
  const windUnitLabel = settings.wind === 'kmh'
    ? language === 'ar' ? 'كم/س' : 'km/h'
    : language === 'ar' ? 'ميل/س' : 'mph';

  const formatTemp = (value: number, digits = 0) =>
    `${toTemperature(value, settings.temperature).toFixed(digits)}°`;
  const formatWind = (value: number) =>
    `${Math.round(toWind(value, settings.wind))} ${windUnitLabel}`;
  const formatTime = (value: string) => {
    if (!value.endsWith('Z') && value.includes('T')) {
      const hour = Number(value.slice(11, 13)) || 0;
      const minute = Number(value.slice(14, 16)) || 0;
      const minText = String(minute).padStart(2, '0');
      if (settings.time === '24') return `${String(hour).padStart(2, '0')}:${minText}`;
      const h12 = hour % 12 || 12;
      const suffix = language === 'ar' ? (hour < 12 ? 'ص' : 'م') : (hour < 12 ? 'AM' : 'PM');
      return `${h12}:${minText} ${suffix}`;
    }
    return new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      hour12: settings.time === '12',
      timeZone: primary?.timezone
    }).format(new Date(value));
  };

  const localTime = useMemo(
    () => primary
      ? new Intl.DateTimeFormat(locale, {
          weekday: 'long',
          hour: 'numeric',
          minute: '2-digit',
          hour12: settings.time === '12',
          timeZone: primary.timezone
        }).format(new Date())
      : '',
    // clockTick refreshes localTime once per minute
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clockTick, locale, primary, settings.time]
  );

  const summary = useMemo(() => {
    if (!current || !todayForecast) return '';
    const description = getWeatherDescription(current.weathercode, language);
    if (language === 'ar') {
      if (todayForecast.precipitationProbability >= 60) {
        return `${description} في الرصد الحالي، ومع المصدر المختار يصل احتمال المطر اليوم إلى ${Math.round(todayForecast.precipitationProbability)}٪.`;
      }
      if (current.windgusts_10m >= 45) {
        return `${description} في الرصد الحالي، مع هبات نشطة تبلغ ${formatWind(current.windgusts_10m)}، والعظمى المتوقعة ${formatTemp(todayForecast.maximum)}.`;
      }
      return `${description} في الرصد الحالي، والعظمى المتوقعة اليوم من المصدر المختار ${formatTemp(todayForecast.maximum)}.`;
    }
    if (todayForecast.precipitationProbability >= 60) {
      return `${description} in the current observation, with today's selected-source rain chance reaching ${Math.round(todayForecast.precipitationProbability)}%.`;
    }
    if (current.windgusts_10m >= 45) {
      return `${description} in the current observation, with active gusts near ${formatWind(current.windgusts_10m)} and a forecast high of ${formatTemp(todayForecast.maximum)}.`;
    }
    return `${description} in the current observation, with a selected-source high of ${formatTemp(todayForecast.maximum)}.`;
  }, [current, todayForecast, language, settings.temperature, settings.wind]);

  const forecastOutlook = useMemo(
    () => buildForecastOutlook({
      days: resolvedForecastDays.slice(0, outlookDays),
      language,
      temperatureUnit: settings.temperature,
      formatTemperature: (value) => formatTemp(value),
      formatWind
    }),
    [
      language,
      outlookDays,
      resolvedForecastDays,
      settings.temperature,
      settings.wind
    ]
  );
  const todayOutlook = useMemo(
    () => buildForecastOutlook({
      days: resolvedForecastDays.slice(0, 1),
      language,
      temperatureUnit: settings.temperature,
      formatTemperature: (value) => formatTemp(value),
      formatWind
    }),
    [
      language,
      resolvedForecastDays,
      settings.temperature,
      settings.wind
    ]
  );
  const alert = todayOutlook.alert;

  const applyForecastSelection = (keys: WeatherModelKey[]) => {
    const orderedKeys = weatherModels
      .map((model) => model.key)
      .filter((key) => keys.includes(key));
    if (!orderedKeys.length) {
      showToast(t.chooseAtLeastOne);
      return;
    }
    if (orderedKeys.length === weatherModels.length) {
      setForecastSource('blend');
      return;
    }
    if (orderedKeys.length === 1) {
      setForecastSource(orderedKeys[0]);
      return;
    }
    setCustomBlendModels(orderedKeys);
    setForecastSource('custom');
  };

  const toggleForecastModel = (key: WeatherModelKey) => {
    const nextKeys = selectedForecastKeys.includes(key)
      ? selectedForecastKeys.filter((selectedKey) => selectedKey !== key)
      : [...selectedForecastKeys, key];
    applyForecastSelection(nextKeys);
  };

  const toggleQuickSource = () => {
    if (quickSourceOpen) {
      setQuickSourceOpen(false);
      return;
    }
    setQuickSourceOpen(true);
  };

  const outlookRangeLabel = outlookDays === 1
    ? t.oneDay
    : outlookDays === 3
      ? t.threeDays
      : t.sevenDays;
  const shareUrl = import.meta.env.PROD
    ? `${window.location.origin}${window.location.pathname}`
    : 'https://global-weather-observatory.netlify.app/';
  const shareSummaryText = current && primary && todayForecast
    ? [
        `${location.name ?? ''}${location.country ? `، ${location.country}` : ''}`,
        `${getWeatherDescription(current.weathercode, language)} · ${formatTemp(current.temperature_2m)}`,
        `${t.high}: ${formatTemp(todayForecast.maximum)} · ${t.low}: ${formatTemp(todayForecast.minimum)}`,
        summary,
        `${t.forecastSource}: ${forecastSourceLabel}`,
        `${t.smartOutlook} — ${outlookRangeLabel}`,
        forecastOutlook.headline,
        ...forecastOutlook.points.map((point) => `• ${point}`),
        forecastOutlook.alert ?? '',
        `${t.updated}: ${formatTime(primary.fetchedAt)}`,
        shareUrl
      ].filter(Boolean).join('\n')
    : summary;

  const isFavorite = favorites.some(
    (item) => Math.abs(item.lat - location.lat) < 0.001 && Math.abs(item.lon - location.lon) < 0.001
  );

  const toggleFavorite = () => {
    if (isFavorite) {
      setFavorites((items) =>
        items.filter(
          (item) => Math.abs(item.lat - location.lat) >= 0.001 || Math.abs(item.lon - location.lon) >= 0.001
        )
      );
    } else {
      setFavorites((items) => uniqueLocations([location, ...items]));
    }
  };

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      setError(language === 'ar' ? 'المتصفح لا يدعم تحديد الموقع' : 'Location is not supported');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) =>
        loadLocation(
          {
            lat: position.coords.latitude,
            lon: position.coords.longitude,
            name: t.locating,
            source: 'geolocation'
          },
          { preserveView: true }
        ),
      () => {
        setLocating(false);
        setError(language === 'ar' ? 'لم نتمكن من الوصول إلى موقعك' : 'We could not access your location');
      },
      { enableHighAccuracy: true, timeout: 12000 }
    );
  };

  const copySummary = async () => {
    const copied = await copyTextToClipboard(shareSummaryText);
    showToast(copied ? t.copied : t.copyFailed);
  };

  const shareWeather = async () => {
    if (!current || !primary) return;
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 630;
    const context = canvas.getContext('2d');
    if (!context) return;

    const gradient = context.createLinearGradient(0, 0, 1200, 630);
    gradient.addColorStop(0, '#07111f');
    gradient.addColorStop(0.55, theme === 'rain' ? '#183a5a' : '#145d83');
    gradient.addColorStop(1, theme === 'night' ? '#38245f' : '#13a0b6');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 1200, 630);
    context.fillStyle = 'rgba(255,255,255,.12)';
    context.beginPath();
    context.arc(950, 110, 230, 0, Math.PI * 2);
    context.fill();
    context.textAlign = language === 'ar' ? 'right' : 'left';
    context.direction = language === 'ar' ? 'rtl' : 'ltr';
    const x = language === 'ar' ? 1080 : 120;
    context.fillStyle = '#ffffff';
    context.font = '700 44px Arial';
    context.fillText(t.brand, x, 100);
    context.font = '700 58px Arial';
    context.fillText(`${location.name ?? ''}، ${location.country ?? ''}`, x, 205);
    context.font = '300 170px Arial';
    context.fillText(formatTemp(current.temperature_2m), x, 390);
    context.font = '500 34px Arial';
    context.fillStyle = 'rgba(255,255,255,.9)';
    context.fillText(summary, x, 465, 930);
    context.font = '600 27px Arial';
    context.fillText(forecastOutlook.headline, x, 520, 930);
    context.font = '400 23px Arial';
    context.fillStyle = 'rgba(255,255,255,.68)';
    context.fillText(t.tagline, x, 580);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return;
    const file = new File([blob], 'weather-card.png', { type: 'image/png' });
    try {
      const canNativeShare = Boolean(navigator.canShare?.({ files: [file] }));
      if (canNativeShare) {
        await navigator.share({ title: t.brand, text: shareSummaryText, files: [file] });
      } else {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'weather-card.png';
        link.click();
        URL.revokeObjectURL(link.href);
        await copyTextToClipboard(shareSummaryText);
      }
      showToast(canNativeShare ? t.downloaded : t.sharePrepared);
    } catch {
      // The user cancelled the system share dialog.
    }
  };

  const installApp = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  const displayedDays = primary?.daily.slice(0, visibleDayCount) ?? [];
  const collapsedDays = 7;
  const dailyTempBounds = useMemo(() => {
    const slice = resolvedForecastDays.slice(0, visibleDayCount);
    if (!slice.length) return { min: 0, max: 1 };
    const lows = slice.map((item) => item.minimum);
    const highs = slice.map((item) => item.maximum);
    return {
      min: Math.min(...lows),
      max: Math.max(...highs)
    };
  }, [resolvedForecastDays, visibleDayCount]);
  const selectedResolvedDay = useMemo(
    () => selectedDay ? resolvedForecastDays.find((item) => item.date === selectedDay.date) ?? null : null,
    [resolvedForecastDays, selectedDay]
  );
  const quickSourcePortal = quickSourceOpen
    ? createPortal(
        <>
          <div
            className="quick-source-backdrop"
            role="presentation"
            onMouseDown={() => setQuickSourceOpen(false)}
          />
          <section
            className="quick-source-panel"
            id="quick-source-panel"
            role="dialog"
            aria-modal={compactLayout}
            aria-label={t.changeForecastSource}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>{t.forecastSource}</span>
                <strong>{t.chooseForecastModels}</strong>
              </div>
              <button
                type="button"
                className="quick-source-close"
                onClick={() => setQuickSourceOpen(false)}
                aria-label={t.close}
              >
                <FiX />
              </button>
            </header>
            <button
              type="button"
              className={forecastSource === 'blend' ? 'quick-all-models active' : 'quick-all-models'}
              onClick={() => applyForecastSelection(weatherModels.map((model) => model.key))}
            >
              <FiGlobe />
              <span><strong>{t.allModels}</strong><small>{t.blend}</small></span>
              <span className="participant-flags">
                {weatherModels.map((model) => (
                  <CountryFlag
                    key={`quick-all-${model.key}`}
                    countryCode={model.countryCode}
                    label={language === 'ar' ? model.nameAr : model.nameEn}
                  />
                ))}
              </span>
            </button>
            <div className="quick-model-grid">
              {weatherModels.map((model) => {
                const checked = selectedForecastKeys.includes(model.key);
                return (
                  <label key={`quick-model-${model.key}`} className={checked ? 'checked' : ''}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleForecastModel(model.key)}
                    />
                    <CountryFlag
                      countryCode={model.countryCode}
                      label={language === 'ar' ? model.nameAr : model.nameEn}
                    />
                    <span>
                      <strong>{model.label}</strong>
                      <small>{language === 'ar' ? model.nameAr : model.nameEn}</small>
                    </span>
                  </label>
                );
              })}
            </div>
            <p>{language === 'ar'
              ? 'يتغير الطقس والملخص والساعات والأيام فورًا مع اختيارك'
              : 'Weather, outlook, hours, and days update immediately with your selection'}</p>
          </section>
        </>,
        document.body
      )
    : null;

  const mapSection = (
    <section className="content-section map-section" id="map">
      <div className="section-heading">
        <div><span>{t.mapTagline}</span><h2>{t.weatherMap}</h2></div>
        <small>{t.selectOnMap}</small>
      </div>
      {!mapActivated ? (
        <button type="button" className="map-launcher glass-card" onClick={() => setMapActivated(true)}>
          <span><FiGlobe /><FiMap /></span>
          <strong>{language === 'ar' ? 'تشغيل الخريطة العالمية التفاعلية' : 'Launch the global interactive map'}</strong>
          <small>
            {language === 'ar'
              ? 'خريطة مسطحة وكرة أرضية وطبقات الطقس والنماذج، وتُحمّل عند الطلب للحفاظ على سرعة الهاتف'
              : 'Flat map, globe, weather layers and models, loaded on demand for mobile speed'}
          </small>
        </button>
      ) : (
        <Suspense fallback={<div className="map-loading glass-card"><div className="weather-loader"><i /><i /><i /></div><span>{t.mapLoading}</span></div>}>
          <WeatherMap
            language={language}
            location={location}
            forecastSource={forecastSource}
            customBlendModels={customBlendModels}
            modelRunTimes={primary?.modelRunTimes}
            reducedMotion={settings.reducedMotion}
            onForecastSourceChange={setForecastSource}
            onUseCurrentLocation={useMyLocation}
            locating={locating}
            onLocationSelect={(nextLocation) => {
              loadLocation(nextLocation);
              window.setTimeout(() => document.querySelector('#overview')?.scrollIntoView({ behavior: 'smooth' }), 80);
            }}
          />
        </Suspense>
      )}
    </section>
  );

  return (
    <div
      className={`app theme-${theme} sky-${atmosphere.period} cond-${atmosphere.condition} thermal-${atmosphere.thermal} wind-${atmosphere.windLevel}${atmosphere.frost ? ' is-frost' : ''}${atmosphere.dustLevel !== 'none' ? ` dust-${atmosphere.dustLevel}` : ''}`}
    >
      <WeatherScene theme={theme} atmosphere={atmosphere} reducedMotion={settings.reducedMotion} />
      <div className="app-overlay" />
      {quickSourcePortal}

      <header className="topbar">
        <a className="brand" href="#overview" aria-label={t.brand}>
          <span className="brand-mark"><FiCloud /><FiSun /></span>
          <span><strong>{t.brand}</strong><small>{t.dataSources}</small></span>
        </a>

        <nav className={mobileMenuOpen ? 'nav-open' : ''}>
          <a href="#overview" onClick={() => setMobileMenuOpen(false)}>{t.overview}</a>
          <a href="#hourly" onClick={() => setMobileMenuOpen(false)}>{t.hourly}</a>
          <a href="#daily" onClick={() => setMobileMenuOpen(false)}>{t.daily}</a>
          <a href="#models" onClick={() => setMobileMenuOpen(false)}>{t.models}</a>
          <a href="#map" onClick={() => setMobileMenuOpen(false)}>{t.weatherMap}</a>
        </nav>

        <div className="top-actions">
          <button
            className="language-toggle"
            type="button"
            onClick={() => setSettings((value) => ({ ...value, language: value.language === 'ar' ? 'en' : 'ar' }))}
          >
            <FiGlobe />
            <span>{language === 'ar' ? 'EN' : 'ع'}</span>
          </button>
          <button className="round-button" type="button" onClick={() => setSettingsOpen(true)} aria-label={t.settings}>
            <FiSettings />
          </button>
          <button className="menu-button" type="button" onClick={() => setMobileMenuOpen((value) => !value)} aria-label="Menu">
            {mobileMenuOpen ? <FiX /> : <FiMenu />}
          </button>
        </div>
      </header>

      <main>
        <section className="search-area">
          <SearchBar
            language={language}
            disabled={loading}
            favorites={favorites}
            recent={recent}
            selectedLocation={location}
            onSelect={loadLocation}
            onUseLocation={useMyLocation}
            onClearRecent={() => setRecent([])}
          />
          {locating && <div className="locating-pill"><FiMapPin /> {t.locating}</div>}
        </section>

        {loading && (
          <section className="loading-state" aria-live="polite">
            <div className="weather-loader"><i /><i /><i /></div>
            <h2>{t.loading}</h2>
            <p>{location.name}، {location.country}</p>
          </section>
        )}

        {error && !loading && (
          <>
            <section className="error-state">
              <WiCloudy />
              <h2>{error}</h2>
              <button type="button" onClick={() => loadLocation(location)}><FiRefreshCw /> {t.retry}</button>
            </section>
            {!(current && primary && today && todayForecast) && mapSection}
          </>
        )}

        {!loading && current && primary && today && todayForecast && (
          <>
            {cached && <div className="cached-banner">{t.useCached}</div>}

            <section className="hero-section" id="overview">
              <div className="location-row">
                <div>
                  <p>
                    <FiMapPin />
                    <CountryFlag countryCode={location.countryCode} label={location.country} />
                    {location.country ?? primary.timezone}
                  </p>
                  <h1>{location.name}</h1>
                  <span>{t.localTime} · {localTime}</span>
                  {(location.source === 'coordinates' || location.source === 'geolocation') && (
                    <small className="location-coordinates">
                      {language === 'ar' ? (
                        <>
                          <span>خط العرض <bdi dir="ltr">{Math.abs(location.lat).toFixed(4)}°</bdi> {location.lat >= 0 ? 'ش' : 'ج'}</span>
                          {' · '}
                          <span>خط الطول <bdi dir="ltr">{Math.abs(location.lon).toFixed(4)}°</bdi> {location.lon >= 0 ? 'ق' : 'غ'}</span>
                        </>
                      ) : (
                        <span dir="ltr">
                          {Math.abs(location.lat).toFixed(4)}° {location.lat >= 0 ? 'N' : 'S'} · {Math.abs(location.lon).toFixed(4)}° {location.lon >= 0 ? 'E' : 'W'}
                        </span>
                      )}
                    </small>
                  )}
                </div>
                <button type="button" className={isFavorite ? 'favorite active' : 'favorite'} onClick={toggleFavorite}>
                  <FiHeart />
                  <span>{isFavorite ? t.removeFavorite : t.favorite}</span>
                </button>
              </div>

              <div className="hero-grid">
                <article className="current-card glass-card">
                  <button
                    ref={quickSourceButtonRef}
                    type="button"
                    className="hero-source-button"
                    aria-expanded={quickSourceOpen}
                    aria-controls="quick-source-panel"
                    onClick={toggleQuickSource}
                  >
                    <FiLayers />
                    <span>
                      <small>{t.forecastSource}</small>
                      <strong>{forecastSourceLabel}</strong>
                    </span>
                    <span className="participant-flags">
                      {todayForecastModels.map((model) => (
                        <CountryFlag
                          key={`quick-button-${model.key}`}
                          countryCode={model.countryCode}
                          label={language === 'ar' ? model.nameAr : model.nameEn}
                        />
                      ))}
                    </span>
                    <FiChevronDown />
                  </button>

                  <div className="current-main">
                    <WeatherIcon code={current.weathercode} isDay={current.is_day} />
                    <div>
                      <div className="current-temperature">{formatTemp(current.temperature_2m)}</div>
                      <h2>{getWeatherDescription(current.weathercode, language)}</h2>
                    </div>
                  </div>

                  <div className="high-low">
                    <span>{t.high} <strong>{formatTemp(todayForecast.maximum)}</strong></span>
                    <span>{t.low} <strong>{formatTemp(todayForecast.minimum)}</strong></span>
                    <span>{t.feels} <strong>{formatTemp(current.apparent_temperature)}</strong></span>
                  </div>

                  {/* Today's relative temperature bar with live current marker */}
                  {(() => {
                    const lowC = todayForecast.minimum;
                    const highC = todayForecast.maximum;
                    const spanC = Math.max(1, highC - lowC);
                    const nowPct = Math.max(0, Math.min(100, ((current.temperature_2m - lowC) / spanC) * 100));
                    return (
                      <div className="hero-temp-range" aria-label={language === 'ar' ? 'مدى حرارة اليوم' : "Today's temperature range"}>
                        <span>{formatTemp(lowC)}</span>
                        <div className="temp-range-track">
                          <div
                            className="temp-range-fill"
                            style={{
                              '--bar-start': '0%',
                              '--bar-width': '100%',
                              '--c-low': tempBarColor(lowC),
                              '--c-high': tempBarColor(highC)
                            } as React.CSSProperties}
                          />
                          <i
                            className="temp-range-dot"
                            style={{ '--dot-pos': `${nowPct}%` } as React.CSSProperties}
                            title={`${t.overview}: ${formatTemp(current.temperature_2m)}`}
                          />
                        </div>
                        <span>{formatTemp(highC)}</span>
                      </div>
                    );
                  })()}

                  <p className="weather-summary">{summary}</p>
                  <div className="hero-footer-row">
                    {alert ? <div className="weather-alert">{alert}</div> : <div className="calm-status">{t.noAlerts}</div>}
                    <div className="hero-buttons">
                      <button type="button" onClick={shareWeather}><FiShare2 /> {t.share}</button>
                      <button type="button" onClick={copySummary}><FiClipboard /> {t.copy}</button>
                    </div>
                  </div>
                </article>

                <div className="quick-metrics">
                  <article className="metric-card glass-card">
                    <div className="metric-card-top">
                      <span><FiDroplet /></span>
                      <i className="metric-scope-tag">{t.today}</i>
                    </div>
                    <div><small>{t.rain}</small><strong>{Math.round(todayForecast.precipitationProbability)}{pctSign}</strong></div>
                    <em>{todayForecast.precipitation.toFixed(1)} {language === 'ar' ? 'ملم' : 'mm'}</em>
                  </article>
                  <article className="metric-card glass-card">
                    <div className="metric-card-top">
                      <span><FiWind /></span>
                      <i className="metric-scope-tag">{language === 'ar' ? 'الآن' : 'Now'}</i>
                    </div>
                    <div><small>{t.wind}</small><strong>{formatWind(current.windspeed_10m)}</strong></div>
                    <em>{t.gusts} {formatWind(current.windgusts_10m)} · {windCompassShort(current.winddirection_10m, language)}</em>
                  </article>
                  <article className="metric-card glass-card">
                    <div className="metric-card-top">
                      <span><WiRaindrop /></span>
                      <i className="metric-scope-tag">{language === 'ar' ? 'الآن' : 'Now'}</i>
                    </div>
                    <div><small>{t.humidity}</small><strong>{Math.round(current.relativehumidity_2m)}{pctSign}</strong></div>
                    <em>{t.clouds} {Math.round(current.cloudcover)}{pctSign}</em>
                  </article>
                  {(() => {
                    const uvInfo = uvRiskInfo(today.uv_index_max, language);
                    return (
                      <article className="metric-card glass-card">
                        <div className="metric-card-top">
                          <span><FiSun /></span>
                          <i className={`metric-scope-tag uv-${uvInfo.tier}`}>{uvInfo.label}</i>
                        </div>
                        <div><small>{t.uv}</small><strong>{today.uv_index_max.toFixed(1)}</strong></div>
                        <em>{language === 'ar' ? 'ذروة اليوم' : 'Daily peak'}</em>
                      </article>
                    );
                  })()}
                </div>
              </div>

              <article className="forecast-outlook compact-outlook glass-card" aria-live="polite">
                <header>
                  <div className="outlook-title-group">
                    <div className="outlook-meta-line">
                      <span>{t.smartOutlook}</span>
                      <span className={`outlook-confidence-pill ${forecastOutlook.confidence}`}>
                        {t.confidence}:{' '}
                        <b>
                          {forecastOutlook.confidence === 'single'
                            ? t.confidenceSingle
                            : forecastOutlook.confidence === 'high'
                              ? t.confidenceHigh
                              : forecastOutlook.confidence === 'medium'
                                ? t.confidenceMedium
                                : t.confidenceLow}
                        </b>
                      </span>
                    </div>
                    <h2>{forecastOutlook.headline}</h2>
                  </div>
                  <div className="outlook-actions-group">
                    <div className="outlook-range" aria-label={t.smartOutlook}>
                      {([
                        { value: 1 as const, label: t.oneDay },
                        { value: 3 as const, label: t.threeDays },
                        { value: 7 as const, label: t.sevenDays }
                      ]).map((option) => (
                        <button
                          type="button"
                          key={`outlook-${option.value}`}
                          className={outlookDays === option.value ? 'active' : ''}
                          onClick={() => setOutlookDays(option.value)}
                        >
                          {option.label}
                        </button>
                      ))}
                    </div>
                    {forecastOutlook.points.length > 2 && (
                      <button
                        type="button"
                        className="outlook-toggle-btn"
                        aria-expanded={outlookExpanded}
                        onClick={() => setOutlookExpanded((v) => !v)}
                      >
                        {outlookExpanded
                          ? (language === 'ar' ? 'أقل' : 'Less')
                          : (language === 'ar' ? 'التفاصيل' : 'More')}
                        <FiChevronDown className={outlookExpanded ? 'rotated' : ''} />
                      </button>
                    )}
                  </div>
                </header>

                <ul className="outlook-points-list">
                  {(outlookExpanded ? forecastOutlook.points : forecastOutlook.points.slice(0, 2)).map((point) => (
                    <li key={point}>{point}</li>
                  ))}
                </ul>

                {forecastOutlook.alert && !(outlookDays === 1 && forecastOutlook.alert === alert) && (
                  <div className="outlook-alert">{forecastOutlook.alert}</div>
                )}
              </article>
            </section>

            <section className="content-section" id="hourly">
              <div className="section-heading">
                <div><span>{t.today}</span><h2>{t.hourly}</h2></div>
                <div className="section-heading-meta">
                  <button
                    type="button"
                    className="section-source-chip"
                    onClick={toggleQuickSource}
                    title={t.changeForecastSource}
                  >
                    <span className="participant-flags">
                      {hourlySourceModels.map((model) => (
                        <CountryFlag
                          key={`hourly-source-${model.key}`}
                          countryCode={model.countryCode}
                          label={language === 'ar' ? model.nameAr : model.nameEn}
                        />
                      ))}
                    </span>
                    <strong>{forecastSourceLabel}</strong>
                    <FiChevronDown />
                  </button>
                  <small>{primary.timezoneAbbreviation} · {t.updated} {formatTime(primary.fetchedAt)}</small>
                </div>
              </div>
              <HourlyChart
                data={sourcedHourly}
                daily={primary.daily}
                currentTime={primary.current.time}
                language={language}
                temperatureUnit={settings.temperature}
                windUnit={settings.wind}
                timeFormat={settings.time}
                onSelect={(hour) => setSelectedHour(hour)}
              />
            </section>

            <section className="content-section" id="daily">
              <div className="section-heading">
                <div><span>{language === 'ar' ? 'حتى ١٦ يومًا' : 'Up to 16 days'}</span><h2>{t.daily}</h2></div>
                <div className="section-heading-meta">
                  <button
                    type="button"
                    className="section-source-chip"
                    onClick={toggleQuickSource}
                    title={t.changeForecastSource}
                  >
                    <span className="participant-flags">
                      {todayForecastModels.map((model) => (
                        <CountryFlag
                          key={`daily-source-chip-${model.key}`}
                          countryCode={model.countryCode}
                          label={language === 'ar' ? model.nameAr : model.nameEn}
                        />
                      ))}
                    </span>
                    <strong>{forecastSourceLabel}</strong>
                    <FiChevronDown />
                  </button>
                  <small>{displayedDays.length} / {primary.daily.length} {t.displayedDays}</small>
                </div>
              </div>

              <div className="daily-list glass-card" role="list">
                {displayedDays.map((day, index) => {
                  const resolvedDay = resolvedForecastDays[index];
                  const participantKeys = resolvedDay?.participantKeys ?? [];
                  const maximum = resolvedDay?.maximum ?? day.temperature_2m_max;
                  const minimum = resolvedDay?.minimum ?? day.temperature_2m_min;
                  const rain = resolvedDay?.precipitation ?? day.precipitation_sum;
                  const rainProb = resolvedDay?.precipitationProbability ?? day.precipitation_probability_max;
                  const maxWind = resolvedDay?.maximumWind ?? day.windspeed_10m_max;
                  const weatherCode = resolvedDay?.weatherCode ?? day.weathercode;
                  const requestedMissing = !hourlySourceKeys.some((key) => participantKeys.includes(key));
                  const globalSpan = Math.max(1, dailyTempBounds.max - dailyTempBounds.min);
                  const barStartPct = Math.max(0, Math.min(92, ((minimum - dailyTempBounds.min) / globalSpan) * 100));
                  const barWidthPct = Math.max(8, Math.min(100 - barStartPct, ((maximum - minimum) / globalSpan) * 100));
                  const todayDotPct = index === 0
                    ? Math.max(0, Math.min(100, ((current.temperature_2m - dailyTempBounds.min) / globalSpan) * 100))
                    : null;

                  return (
                    <button
                      type="button"
                      role="listitem"
                      className={`day-row ${index === 0 ? 'is-today' : ''}`}
                      key={day.date}
                      onClick={() => setSelectedDay({
                        ...day,
                        hourly: sourcedHourly.filter((hour) => hour.time.startsWith(day.date))
                      })}
                    >
                      <div className="day-row-date">
                        <strong>
                          {index === 0
                            ? t.today
                            : formatUtcDate(day.date, locale, { weekday: 'long' })}
                        </strong>
                        <span>{formatUtcDate(day.date, locale, { day: 'numeric', month: 'short' })}</span>
                      </div>

                      <div className="day-row-condition">
                        <WeatherIcon code={weatherCode} />
                        <span>{getWeatherDescription(weatherCode, language)}</span>
                      </div>

                      <div className={`day-row-rain ${rainProb >= 30 || rain >= 0.5 ? 'wet' : ''}`}>
                        <FiDroplet />
                        <strong>{Math.round(rainProb)}{pctSign}</strong>
                        {rain >= 0.1 && (
                          <small>{rain >= 10 ? rain.toFixed(0) : rain.toFixed(1)} {language === 'ar' ? 'ملم' : 'mm'}</small>
                        )}
                      </div>

                      <div className="day-row-range">
                        <span className="range-low">{formatTemp(minimum)}</span>
                        <div className="temp-range-track">
                          <div
                            className="temp-range-fill"
                            style={{
                              '--bar-start': `${barStartPct}%`,
                              '--bar-width': `${barWidthPct}%`,
                              '--c-low': tempBarColor(minimum),
                              '--c-high': tempBarColor(maximum)
                            } as React.CSSProperties}
                          />
                          {todayDotPct !== null && (
                            <>
                              <span
                                className="temp-dot-badge"
                                style={{ '--dot-pos': `${todayDotPct}%` } as React.CSSProperties}
                                aria-label={`${language === 'ar' ? 'الآن' : 'Now'} ${formatTemp(current.temperature_2m)}`}
                              >
                                {formatTemp(current.temperature_2m)}
                              </span>
                              <i
                                className="temp-range-dot"
                                style={{ '--dot-pos': `${todayDotPct}%` } as React.CSSProperties}
                              />
                            </>
                          )}
                          <span className="range-hover-tip" aria-hidden="true">
                            {(() => {
                              const spreadDisplay = Math.round(
                                Math.abs(toTemperature(maximum, settings.temperature) - toTemperature(minimum, settings.temperature))
                              );
                              return language === 'ar'
                                ? `${t.low} ${formatTemp(minimum)} · ${t.high} ${formatTemp(maximum)} · الفارق ${spreadDisplay}°${todayDotPct !== null ? ` · الآن ${formatTemp(current.temperature_2m)}` : ''}`
                                : `${t.low} ${formatTemp(minimum)} · ${t.high} ${formatTemp(maximum)} · Spread ${spreadDisplay}°${todayDotPct !== null ? ` · Now ${formatTemp(current.temperature_2m)}` : ''}`;
                            })()}
                          </span>
                        </div>
                        <strong className="range-high">{formatTemp(maximum)}</strong>
                      </div>

                      <div className="day-row-wind">
                        <FiWind />
                        <span>{formatWind(maxWind)}</span>
                        {requestedMissing && (
                          <em
                            className="day-fallback-tag"
                            title={language === 'ar'
                              ? 'خارج مدى النموذج المختار؛ يُعرض متوسط النماذج المتاحة'
                              : 'Outside selected model range; showing available models'}
                          >
                            {language === 'ar' ? 'نماذج بديلة' : 'Fallback'}
                          </em>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="daily-actions">
                {visibleDayCount < primary.daily.length && (
                  <button
                    type="button"
                    className="daily-more primary"
                    onClick={() => setVisibleDayCount(primary.daily.length)}
                  >
                    {t.showAllDays} ({primary.daily.length}) <FiChevronDown />
                  </button>
                )}
                {visibleDayCount > collapsedDays && (
                  <button
                    type="button"
                    className="daily-more"
                    onClick={() => setVisibleDayCount(collapsedDays)}
                  >
                    {t.collapseDays} ({collapsedDays})
                  </button>
                )}
              </div>
            </section>

            <section className="content-section model-section" id="models">
              <div className="section-heading">
                <div><span>{t.modelAgreement}</span><h2>{t.models}</h2></div>
                <small>{t.modelNote}</small>
              </div>
              <div className="glass-card model-card">
                <ModelChart
                  daily={primary.daily}
                  allHourly={primary.allHourly}
                  currentModels={primary.modelTemps}
                  modelRunTimes={primary.modelRunTimes}
                  currentTime={primary.current.time}
                  timezone={primary.timezone}
                  externalSources={{
                    visualCrossing: weather.visualCrossing,
                    weatherApiCom: weather.weatherApiCom
                  }}
                  language={language}
                  temperatureUnit={settings.temperature}
                  windUnit={settings.wind}
                  timeFormat={settings.time}
                  selectedModel={forecastSource}
                  onSelectModel={setForecastSource}
                  onApplySelection={applyForecastSelection}
                  comparisonModels={comparisonModels}
                  customBlendModels={customBlendModels}
                  comparisonRange={comparisonRange}
                  onComparisonModelsChange={setComparisonModels}
                  onCustomBlendModelsChange={setCustomBlendModels}
                  onComparisonRangeChange={setComparisonRange}
                />
              </div>
            </section>

            {mapSection}

            <section className="content-section" id="details">
              <div className="section-heading">
                <div><span>{language === 'ar' ? 'قراءة شاملة' : 'Complete reading'}</span><h2>{t.details}</h2></div>
              </div>
              <div className="details-grid">
                {[
                  { icon: <FiThermometer />, label: t.feels, value: formatTemp(current.apparent_temperature) },
                  { icon: <FiDroplet />, label: t.humidity, value: `${Math.round(current.relativehumidity_2m)}${pctSign}` },
                  { icon: <FiWind />, label: t.wind, value: formatWind(current.windspeed_10m) },
                  { icon: <WiStrongWind />, label: t.gusts, value: formatWind(current.windgusts_10m) },
                  { icon: <FiCompass />, label: language === 'ar' ? 'اتجاه الرياح' : 'Wind direction', value: `${Math.round(current.winddirection_10m)}° · ${windCompassShort(current.winddirection_10m, language)}` },
                  { icon: <FiEye />, label: t.visibility, value: `${((currentHour?.visibility ?? 0) / 1000).toFixed(1)} ${language === 'ar' ? 'كم' : 'km'}` },
                  { icon: <FiActivity />, label: t.pressure, value: `${Math.round(current.pressure_msl)} ${language === 'ar' ? 'هكتوباسكال' : 'hPa'}` },
                  { icon: <FiCloud />, label: t.clouds, value: `${Math.round(current.cloudcover)}${pctSign}` },
                  { icon: <FiSun />, label: t.uv, value: today.uv_index_max.toFixed(1) },
                  { icon: <FiSunrise />, label: t.sunrise, value: formatTime(today.sunrise) },
                  { icon: <FiSunset />, label: t.sunset, value: formatTime(today.sunset) },
                  { icon: <WiRaindrop />, label: t.precipitation, value: `${todayForecast.precipitation.toFixed(1)} ${language === 'ar' ? 'ملم' : 'mm'}` }
                ].map((item) => (
                  <article className="detail-card glass-card" key={item.label}>
                    <span>{item.icon}</span>
                    <small>{item.label}</small>
                    <strong>{item.value}</strong>
                  </article>
                ))}
              </div>
              {(() => {
                const dustValue = typeof current.dust === 'number' && Number.isFinite(current.dust)
                  ? Math.round(current.dust)
                  : null;
                const dustBadge =
                  dustValue === null
                    ? language === 'ar' ? 'غير متوفر' : 'Unavailable'
                    : atmosphere.dustLevel === 'heavy'
                      ? language === 'ar' ? 'عاصفة غبارية' : 'Heavy dust'
                      : atmosphere.dustLevel === 'moderate'
                        ? language === 'ar' ? 'غبار ملحوظ' : 'Moderate dust'
                        : atmosphere.dustLevel === 'light'
                          ? language === 'ar' ? 'غبار خفيف' : 'Light dust'
                          : language === 'ar' ? 'هواء صافٍ' : 'Clear air';
                return (
                  <article className={`dust-detail-card glass-card dust-tone-${atmosphere.dustLevel}`}>
                    <span className="dust-detail-icon"><FiWind /></span>
                    <div className="dust-detail-body">
                      <small>{language === 'ar' ? 'الغبار الجوي العالق' : 'Airborne dust'}</small>
                      <strong>
                        {dustValue !== null
                          ? `${dustValue} ${language === 'ar' ? 'مكغ/م³' : 'µg/m³'}`
                          : '—'}
                      </strong>
                    </div>
                    <em className="dust-detail-badge">{dustBadge}</em>
                  </article>
                );
              })()}
            </section>

            <section className="content-section sources-section">
              <div className="section-heading">
                <div><span>{language === 'ar' ? 'تحديث مباشر' : 'Live updates'}</span><h2>{t.sources}</h2></div>
              </div>
              <div className="source-grid">
                {[
                  { name: 'Open-Meteo', data: weather.openMeteo?.current, color: '#64d8ff' },
                  { name: 'Visual Crossing', data: weather.visualCrossing?.current, color: '#63f2bb' },
                  { name: 'WeatherAPI', data: weather.weatherApiCom?.current, color: '#c5a3ff' }
                ].map((source) => (
                  <article className="source-card glass-card" key={source.name}>
                    <i style={{ background: source.color }} />
                    <div><strong>{source.name}</strong><span>{source.data ? t.available : t.unavailable}</span></div>
                    <b>{source.data ? formatTemp(source.data.temperature_2m) : '—'}</b>
                  </article>
                ))}
              </div>
              <div className="model-source-status">
                <div className="source-subheading">
                  <strong>{language === 'ar' ? 'نماذج التوقع العالمية' : 'Global forecast models'}</strong>
                  <span>{language === 'ar' ? 'المدة القصوى المنشورة لكل نموذج' : 'Published maximum range for each model'}</span>
                </div>
                <div className="model-status-grid">
                  {weatherModels.map((model) => {
                    const available = primary.modelTemps[model.key] !== null;
                    return (
                      <article className="model-status-card glass-card" key={`status-${model.key}`}>
                        <CountryFlag countryCode={model.countryCode} label={language === 'ar' ? model.nameAr : model.nameEn} />
                        <div>
                          <strong>{model.label}</strong>
                          <span>{language === 'ar' ? model.nameAr : model.nameEn}</span>
                        </div>
                        <b>{formatDaysCount(model.forecastDays, language)}</b>
                        <em className={available ? 'available' : ''}>{available ? t.available : t.unavailable}</em>
                      </article>
                    );
                  })}
                </div>
              </div>
              <div className="map-source-strip glass-card">
                <span>{language === 'ar' ? 'خدمات الخرائط والرصد المفتوحة' : 'Open mapping and observation services'}</span>
                <b>OpenFreeMap</b>
                <b>DWD</b>
                <b>EUMETSAT</b>
                <b>RainViewer</b>
                <b>GDACS</b>
              </div>
            </section>
          </>
        )}
      </main>

      <footer>
        <div className="footer-brand">
          <span className="brand-mark"><FiCloud /><FiSun /></span>
          <div><strong>{t.brand}</strong><p>{t.tagline}</p></div>
        </div>
        <p>{t.developer} © {new Date().getFullYear()}</p>
        <div className="footer-actions">
          {installPrompt && <button type="button" onClick={installApp}><FiDownload /> {t.install}</button>}
          <button type="button" onClick={() => setSettingsOpen(true)}><FiSettings /> {t.settings}</button>
        </div>
      </footer>

      {settingsOpen && (
        <div className="settings-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <aside className="settings-panel" onMouseDown={(event) => event.stopPropagation()}>
            <header><h2>{t.settings}</h2><button type="button" aria-label={t.close} onClick={() => setSettingsOpen(false)}><FiX /></button></header>
            <label>
              <span>{language === 'ar' ? 'اللغة' : 'Language'}</span>
              <select
                value={settings.language}
                onChange={(event) => setSettings((value) => ({ ...value, language: event.target.value as 'ar' | 'en' }))}
              >
                <option value="ar">العربية</option>
                <option value="en">English</option>
              </select>
            </label>
            <label>
              <span>{language === 'ar' ? 'وحدة الحرارة' : 'Temperature unit'}</span>
              <div className="segmented">
                <button type="button" className={settings.temperature === 'c' ? 'active' : ''} onClick={() => setSettings((value) => ({ ...value, temperature: 'c' }))}>{language === 'ar' ? 'مئوية' : 'Celsius'}</button>
                <button type="button" className={settings.temperature === 'f' ? 'active' : ''} onClick={() => setSettings((value) => ({ ...value, temperature: 'f' }))}>{language === 'ar' ? 'فهرنهايت' : 'Fahrenheit'}</button>
              </div>
            </label>
            <label>
              <span>{language === 'ar' ? 'وحدة الرياح' : 'Wind unit'}</span>
              <div className="segmented">
                <button type="button" className={settings.wind === 'kmh' ? 'active' : ''} onClick={() => setSettings((value) => ({ ...value, wind: 'kmh' }))}>{language === 'ar' ? 'كيلومتر/ساعة' : 'km/h'}</button>
                <button type="button" className={settings.wind === 'mph' ? 'active' : ''} onClick={() => setSettings((value) => ({ ...value, wind: 'mph' }))}>{language === 'ar' ? 'ميل/ساعة' : 'mph'}</button>
              </div>
            </label>
            <label>
              <span>{language === 'ar' ? 'تنسيق الوقت' : 'Time format'}</span>
              <div className="segmented">
                <button type="button" className={settings.time === '12' ? 'active' : ''} onClick={() => setSettings((value) => ({ ...value, time: '12' }))}>{language === 'ar' ? '١٢' : '12'}</button>
                <button type="button" className={settings.time === '24' ? 'active' : ''} onClick={() => setSettings((value) => ({ ...value, time: '24' }))}>{language === 'ar' ? '٢٤' : '24'}</button>
              </div>
            </label>
            <label className="switch-row">
              <span>{language === 'ar' ? 'تقليل الحركة والمؤثرات' : 'Reduce motion and effects'}</span>
              <input
                type="checkbox"
                checked={settings.reducedMotion}
                onChange={(event) => setSettings((value) => ({ ...value, reducedMotion: event.target.checked }))}
              />
            </label>
          </aside>
        </div>
      )}

      <WeatherModal
        day={selectedDay}
        resolvedDay={selectedResolvedDay}
        hour={selectedHour}
        daily={primary?.daily}
        language={language}
        temperatureUnit={settings.temperature}
        windUnit={settings.wind}
        timeFormat={settings.time}
        onClose={() => {
          setSelectedDay(null);
          setSelectedHour(null);
        }}
      />

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

export default App;
