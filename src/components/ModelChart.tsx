import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  FiActivity,
  FiAlertTriangle,
  FiBarChart2,
  FiCheck,
  FiCloud,
  FiCloudRain,
  FiCompass,
  FiGrid,
  FiLayers,
  FiRotateCcw,
  FiThermometer,
  FiTrendingUp,
  FiWind
} from 'react-icons/fi';
import CountryFlag from './CountryFlag';
import WeatherIcon from './WeatherIcon';
import { formatDaysCount, getWeatherDescription, translations, weatherModels } from '../constants';
import {
  ComparisonRange,
  DailyForecast,
  ExternalWeatherData,
  ForecastSource,
  HourlyForecast,
  Language,
  ModelRunTimes,
  ModelTemperature,
  ModelWorkspaceMode,
  TemperatureUnit,
  TimeFormat,
  WeatherModelKey,
  WindUnit
} from '../types';

type TimeGranularity = 'daily' | '3h' | 'hourly';
type ComparisonMetric = 'temperature' | 'precipitation' | 'wind' | 'clouds' | 'pressure';
type TempSeriesMode = 'high' | 'low' | 'both';
type DisplayViewMode = 'both' | 'table' | 'chart';

interface Props {
  daily: DailyForecast[];
  allHourly: HourlyForecast[];
  currentModels: ModelTemperature;
  modelRunTimes?: ModelRunTimes;
  currentTime?: string;
  timezone?: string;
  externalSources?: {
    visualCrossing: ExternalWeatherData | null;
    weatherApiCom: ExternalWeatherData | null;
  };
  language: Language;
  temperatureUnit: TemperatureUnit;
  windUnit: WindUnit;
  timeFormat: TimeFormat;
  selectedModel: ForecastSource;
  comparisonModels: WeatherModelKey[];
  customBlendModels: WeatherModelKey[];
  comparisonRange: ComparisonRange;
  onSelectModel: (model: ForecastSource) => void;
  onApplySelection?: (models: WeatherModelKey[]) => void;
  onComparisonModelsChange: (models: WeatherModelKey[]) => void;
  onCustomBlendModelsChange: (models: WeatherModelKey[]) => void;
  onComparisonRangeChange: (range: ComparisonRange) => void;
}

interface ModelStepReading {
  tempHigh: number | null;
  tempLow: number | null;
  precip: number | null;
  snow: number | null;
  precipProb: number | null;
  wind: number | null;
  gusts: number | null;
  windDir: number | null;
  clouds: number | null;
  pressure: number | null;
  weatherCode: number | null;
}

interface ComparisonStep {
  id: string;
  date: string;
  hour: number | null;
  isNight: boolean;
  isNewDay: boolean;
  shortLabel: string;
  subLabel: string;
  fullLabel: string;
  models: Record<WeatherModelKey, ModelStepReading>;
}

const MODEL_KEYS: WeatherModelKey[] = weatherModels.map((model) => model.key);

const convertTemp = (value: number, unit: TemperatureUnit) =>
  unit === 'f' ? (value * 9) / 5 + 32 : value;

const convertTempDelta = (deltaC: number, unit: TemperatureUnit) =>
  unit === 'f' ? (deltaC * 9) / 5 : deltaC;

const convertWind = (value: number, unit: WindUnit) =>
  unit === 'mph' ? value * 0.621371 : value;

const finiteValues = (values: Array<number | null | undefined>): number[] =>
  values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

const average = (values: Array<number | null | undefined>): number | null => {
  const valid = finiteValues(values);
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null;
};

const toggleModel = (
  key: WeatherModelKey,
  selected: WeatherModelKey[],
  minimum: number
) => selected.includes(key)
  ? selected.length > minimum ? selected.filter((item) => item !== key) : selected
  : [...selected, key];

/** Timezone-safe UTC midday date for YYYY-MM-DD strings so negative UTC offsets never shift a day back. */
const parseIsoDateUtc = (dateStr: string): Date => {
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(year || 2026, (month || 1) - 1, day || 1, 12, 0, 0));
};

const formatUtcDate = (
  dateStr: string,
  locale: string,
  options: Intl.DateTimeFormatOptions
): string => new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(parseIsoDateUtc(dateStr));

const formatWallHour = (hour: number, timeFormat: TimeFormat, language: Language): string => {
  if (timeFormat === '24') return `${String(hour).padStart(2, '0')}:00`;
  const h12 = hour % 12 || 12;
  const suffix = language === 'ar' ? (hour < 12 ? 'ص' : 'م') : (hour < 12 ? 'AM' : 'PM');
  return `${h12} ${suffix}`;
};

const formatRunCycleCode = (isoUtc: string | null | undefined): string | null => {
  if (!isoUtc) return null;
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getUTCHours()).padStart(2, '0');
  return `${hh}Z`;
};

const formatRunTooltip = (
  isoUtc: string | null | undefined,
  timezone: string | undefined,
  language: Language
): string => {
  if (!isoUtc) return language === 'ar' ? 'وقت التحديث غير متاح' : 'Run time unavailable';
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const dayUtc = `${date.getUTCDate()}/${date.getUTCMonth() + 1}`;
  const localText = new Intl.DateTimeFormat(language === 'ar' ? 'ar-JO' : 'en-US', {
    hour: 'numeric',
    minute: '2-digit',
    day: 'numeric',
    month: 'short',
    timeZone: timezone
  }).format(date);
  return language === 'ar'
    ? `تشغيل النموذج: ${dayUtc} الساعة ${hh}:00 عالمي (${localText} محلي)`
    : `Model run: ${dayUtc} ${hh}:00 UTC (${localText} local)`;
};

const computeNiceScale = (
  rawMin: number,
  rawMax: number,
  options: { clampZero?: boolean; minSpan?: number; tickCount?: number } = {}
) => {
  const { clampZero = false, minSpan = 4, tickCount = 5 } = options;
  let lo = rawMin;
  let hi = rawMax;
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = minSpan;
  }
  const span = Math.max(minSpan, hi - lo);
  const pad = span * 0.14;
  lo = clampZero ? Math.max(0, lo - pad) : lo - pad;
  hi = hi + pad;
  const roughStep = (hi - lo) / Math.max(2, tickCount - 1);
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep || 1)));
  const normalized = roughStep / magnitude;
  const niceNorm = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
  const step = niceNorm * magnitude;
  const min = clampZero ? Math.max(0, Math.floor(lo / step) * step) : Math.floor(lo / step) * step;
  let max = Math.ceil(hi / step) * step;
  if (max <= min) max = min + step * 4;
  const ticks: number[] = [];
  for (let v = min; v <= max + step * 0.001; v += step) {
    ticks.push(Number(v.toFixed(2)));
  }
  return { min, max, ticks };
};

const tempTint = (tempC: number | null): string | undefined => {
  if (tempC === null) return undefined;
  if (tempC <= 0) return 'rgba(116, 198, 255, 0.24)';
  if (tempC <= 8) return 'rgba(100, 216, 255, 0.14)';
  if (tempC <= 18) return 'rgba(99, 242, 187, 0.10)';
  if (tempC <= 28) return 'rgba(255, 196, 102, 0.14)';
  if (tempC <= 36) return 'rgba(255, 134, 92, 0.20)';
  return 'rgba(255, 92, 122, 0.26)';
};

const precipTint = (mm: number | null): string | undefined => {
  if (mm === null || mm < 0.2) return undefined;
  if (mm < 2) return 'rgba(100, 216, 255, 0.13)';
  if (mm < 8) return 'rgba(72, 184, 255, 0.22)';
  if (mm < 20) return 'rgba(54, 146, 255, 0.30)';
  return 'rgba(130, 114, 255, 0.36)';
};

const windTint = (kmh: number | null): string | undefined => {
  if (kmh === null || kmh < 18) return undefined;
  if (kmh < 32) return 'rgba(99, 242, 187, 0.14)';
  if (kmh < 50) return 'rgba(255, 196, 102, 0.20)';
  return 'rgba(255, 112, 140, 0.26)';
};

const pressureTint = (hpa: number | null): string | undefined => {
  if (hpa === null) return undefined;
  if (hpa <= 1006) return 'rgba(100, 180, 255, 0.22)';
  if (hpa <= 1012) return 'rgba(100, 216, 255, 0.10)';
  if (hpa >= 1024) return 'rgba(255, 196, 102, 0.16)';
  return undefined;
};

const agreementTier = (score: number | null): 'single' | 'high' | 'medium' | 'low' => {
  if (score === null) return 'single';
  if (score >= 75) return 'high';
  if (score >= 50) return 'medium';
  return 'low';
};

const circularWindMean = (dirs: number[]): number | null => {
  if (!dirs.length) return null;
  let sinSum = 0;
  let cosSum = 0;
  dirs.forEach((deg) => {
    const rad = (deg * Math.PI) / 180;
    sinSum += Math.sin(rad);
    cosSum += Math.cos(rad);
  });
  if (Math.abs(sinSum) < 1e-6 && Math.abs(cosSum) < 1e-6) return null;
  return ((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360;
};

const windCompass = (deg: number | null, language: Language): string => {
  if (deg === null) return '';
  const dirsAr = ['ش', 'ش.ق', 'ق', 'ج.ق', 'ج', 'ج.غ', 'غ', 'ش.غ'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(((deg % 360) / 45)) % 8;
  return language === 'ar' ? dirsAr[idx] : dirsEn[idx];
};

const isModelActiveInStep = (reading: ModelStepReading): boolean =>
  reading.tempHigh !== null || reading.tempLow !== null;

export default function ModelChart({
  daily,
  allHourly,
  currentModels,
  modelRunTimes,
  currentTime,
  timezone,
  externalSources,
  language,
  temperatureUnit,
  windUnit,
  timeFormat,
  selectedModel,
  comparisonModels,
  customBlendModels,
  comparisonRange,
  onSelectModel,
  onApplySelection,
  onComparisonModelsChange,
  onCustomBlendModelsChange,
  onComparisonRangeChange
}: Props) {
  const t = translations[language];
  const locale = language === 'ar' ? 'ar-JO' : 'en-US';
  const pctSign = language === 'ar' ? '٪' : '%';
  const mmLabel = language === 'ar' ? 'ملم' : 'mm';
  const cmLabel = language === 'ar' ? 'سم' : 'cm';
  const windLabel = windUnit === 'kmh'
    ? (language === 'ar' ? 'كم/س' : 'km/h')
    : (language === 'ar' ? 'ميل/س' : 'mph');
  const hpaShort = language === 'ar' ? 'هـ.ب' : 'hPa';

  const [workspaceMode, setWorkspaceMode] = useState<ModelWorkspaceMode>('compare');
  const [granularity, setGranularity] = useState<TimeGranularity>('daily');
  const [metric, setMetric] = useState<ComparisonMetric>('temperature');
  const [tempSeriesMode, setTempSeriesMode] = useState<TempSeriesMode>('high');
  const [displayMode, setDisplayMode] = useState<DisplayViewMode>('both');
  const [activeStepIndex, setActiveStepIndex] = useState<number>(0);
  const [highlightedModel, setHighlightedModel] = useState<WeatherModelKey | null>(null);
  const tableScrollRef = useRef<HTMLDivElement>(null);

  const activeSelection = workspaceMode === 'compare' ? comparisonModels : customBlendModels;
  const activeModels = useMemo(
    () => weatherModels.filter((model) => activeSelection.includes(model.key)),
    [activeSelection]
  );

  // Actual available forecast days returned by the API for each model
  const actualModelDays = useMemo(() => {
    const counts = {} as Record<WeatherModelKey, number>;
    weatherModels.forEach((model) => {
      const n = daily.filter((day) => day.modelMaxTemps[model.key] !== null).length;
      counts[model.key] = n || model.forecastDays;
    });
    return counts;
  }, [daily]);

  // Build unified comparison steps for daily, 3-hourly, or hourly granularity
  const steps = useMemo<ComparisonStep[]>(() => {
    const selection = workspaceMode === 'compare' ? comparisonModels : customBlendModels;
    if (granularity === 'daily' || workspaceMode === 'blend') {
      const filteredDays = daily.filter((day) => {
        if (comparisonRange === 'common') {
          return selection.every((key) => day.modelMaxTemps[key] !== null && day.modelMinTemps[key] !== null);
        }
        return selection.some((key) => day.modelMaxTemps[key] !== null || day.modelMinTemps[key] !== null);
      });
      return filteredDays.map((day, idx) => {
        const shortDay = idx === 0
          ? t.today
          : formatUtcDate(day.date, locale, { weekday: 'short' });
        const shortNum = formatUtcDate(day.date, locale, { day: 'numeric', month: 'numeric' });
        const fullLabel = formatUtcDate(day.date, locale, { weekday: 'long', day: 'numeric', month: 'long' });
        const models = {} as Record<WeatherModelKey, ModelStepReading>;
        MODEL_KEYS.forEach((key) => {
          models[key] = {
            tempHigh: day.modelMaxTemps[key],
            tempLow: day.modelMinTemps[key],
            precip: day.modelPrecipitation[key],
            snow: day.modelSnowfall?.[key] ?? null,
            precipProb: day.modelPrecipitationProbabilityMax?.[key] ?? null,
            wind: day.modelWindSpeedMax?.[key] ?? null,
            gusts: day.modelWindGustsMax?.[key] ?? null,
            windDir: day.modelWindDirections?.[key] ?? null,
            clouds: day.modelCloudCover?.[key] ?? null,
            pressure: day.modelPressure?.[key] ?? null,
            weatherCode: day.modelWeatherCodes[key]
          };
        });
        return {
          id: day.date,
          date: day.date,
          hour: null,
          isNight: false,
          isNewDay: true,
          shortLabel: shortDay,
          subLabel: shortNum,
          fullLabel,
          models
        };
      });
    }

    // Hourly or 3-hourly steps starting from current location time
    const startPrefix = currentTime ? currentTime.slice(0, 13) : '';
    const foundIdx = startPrefix
      ? allHourly.findIndex((item) => item.time.slice(0, 13) >= startPrefix)
      : 0;
    const startIdx = Math.max(0, foundIdx);

    if (granularity === 'hourly') {
      const slice = allHourly.slice(startIdx, startIdx + 48);
      const rawSteps = slice.map((item, idx) => {
        const date = item.time.slice(0, 10);
        const hour = Number(item.time.slice(11, 13)) || 0;
        const prevDate = idx > 0 ? slice[idx - 1].time.slice(0, 10) : '';
        const isNewDay = idx === 0 || date !== prevDate;
        const models = {} as Record<WeatherModelKey, ModelStepReading>;
        MODEL_KEYS.forEach((key) => {
          const temp = item.modelTemps[key];
          models[key] = {
            tempHigh: temp,
            tempLow: temp,
            precip: item.modelPrecipitation[key],
            snow: item.modelSnowfall?.[key] ?? null,
            precipProb: item.modelPrecipitationProbabilities[key],
            wind: item.modelWindSpeeds[key],
            gusts: item.modelWindGusts?.[key] ?? null,
            windDir: item.modelWindDirections?.[key] ?? null,
            clouds: item.modelCloudCover?.[key] ?? null,
            pressure: item.modelPressure?.[key] ?? null,
            weatherCode: item.modelWeatherCodes[key]
          };
        });
        return {
          id: item.time,
          date,
          hour,
          isNight: hour < 6 || hour >= 19,
          isNewDay,
          shortLabel: formatWallHour(hour, timeFormat, language),
          subLabel: isNewDay ? formatUtcDate(date, locale, { weekday: 'short', day: 'numeric' }) : '',
          fullLabel: `${formatUtcDate(date, locale, { weekday: 'long', day: 'numeric', month: 'short' })} · ${formatWallHour(hour, timeFormat, language)}`,
          models
        };
      });
      return rawSteps.filter((step) =>
        comparisonRange === 'common'
          ? selection.every((key) => isModelActiveInStep(step.models[key]))
          : selection.some((key) => isModelActiveInStep(step.models[key]))
      );
    }

    // 3-hourly granularity: aligned to 00/03/06/09/12/15/18/21, up to 10 days (80 slots)
    const future = allHourly.slice(startIdx, startIdx + 240);
    const grouped: ComparisonStep[] = [];
    for (let i = 0; i < future.length; i += 1) {
      const slot = future[i];
      const hour = Number(slot.time.slice(11, 13)) || 0;
      if (i > 0 && hour % 3 !== 0) continue;
      const windowHours = future.slice(i, i + 3);
      const date = slot.time.slice(0, 10);
      const prevDate = grouped.length ? grouped[grouped.length - 1].date : '';
      const isNewDay = grouped.length === 0 || date !== prevDate;
      const models = {} as Record<WeatherModelKey, ModelStepReading>;
      MODEL_KEYS.forEach((key) => {
        const temp = slot.modelTemps[key];
        const precipVals = finiteValues(windowHours.map((h) => h.modelPrecipitation[key]));
        const snowVals = finiteValues(windowHours.map((h) => h.modelSnowfall?.[key]));
        const probVals = finiteValues(windowHours.map((h) => h.modelPrecipitationProbabilities[key]));
        const windVals = finiteValues(windowHours.map((h) => h.modelWindSpeeds[key]));
        const gustVals = finiteValues(windowHours.map((h) => h.modelWindGusts?.[key]));
        const dirVals = finiteValues(windowHours.map((h) => h.modelWindDirections?.[key]));
        const cloudVals = finiteValues(windowHours.map((h) => h.modelCloudCover?.[key]));
        const pressVals = finiteValues(windowHours.map((h) => h.modelPressure?.[key]));
        const hasModel = temp !== null;
        models[key] = {
          tempHigh: temp,
          tempLow: temp,
          precip: hasModel && precipVals.length ? precipVals.reduce((s, v) => s + v, 0) : null,
          snow: hasModel && snowVals.length ? snowVals.reduce((s, v) => s + v, 0) : null,
          precipProb: hasModel && probVals.length ? Math.max(...probVals) : null,
          wind: hasModel && windVals.length ? Math.max(...windVals) : null,
          gusts: hasModel && gustVals.length ? Math.max(...gustVals) : null,
          windDir: hasModel ? circularWindMean(dirVals) : null,
          clouds: hasModel ? average(cloudVals) : null,
          pressure: hasModel ? average(pressVals) : null,
          weatherCode: slot.modelWeatherCodes[key]
        };
      });
      const include = comparisonRange === 'common'
        ? selection.every((key) => isModelActiveInStep(models[key]))
        : selection.some((key) => isModelActiveInStep(models[key]));
      if (include) {
        grouped.push({
          id: slot.time,
          date,
          hour,
          isNight: hour < 6 || hour >= 19,
          isNewDay,
          shortLabel: formatWallHour(hour, timeFormat, language),
          subLabel: isNewDay ? formatUtcDate(date, locale, { weekday: 'short', day: 'numeric' }) : '',
          fullLabel: `${formatUtcDate(date, locale, { weekday: 'long', day: 'numeric', month: 'short' })} · ${formatWallHour(hour, timeFormat, language)}`,
          models
        });
      }
      if (grouped.length >= 56) break;
    }
    return grouped;
  }, [
    allHourly,
    comparisonModels,
    comparisonRange,
    currentTime,
    customBlendModels,
    daily,
    granularity,
    language,
    locale,
    t.today,
    timeFormat,
    workspaceMode
  ]);

  // Reset active step cleanly whenever dataset, city, range, granularity, or metric changes (zero stale readings!)
  const firstStepId = steps[0]?.id ?? '';
  const stepCount = steps.length;
  useEffect(() => {
    setActiveStepIndex(0);
  }, [firstStepId, stepCount, comparisonRange, granularity, workspaceMode]);

  useEffect(() => {
    if (highlightedModel && !activeSelection.includes(highlightedModel)) {
      setHighlightedModel(null);
    }
  }, [activeSelection, highlightedModel]);

  const safeActiveIndex = steps.length ? Math.min(activeStepIndex, steps.length - 1) : -1;
  const activeStep = safeActiveIndex >= 0 ? steps[safeActiveIndex] : null;

  // Value accessor in display units for active metric
  const getMetricDisplayValue = (
    reading: ModelStepReading,
    targetMetric: ComparisonMetric,
    series: 'primary' | 'secondary' = 'primary'
  ): number | null => {
    if (targetMetric === 'temperature') {
      const raw = granularity === 'daily' && series === 'secondary'
        ? reading.tempLow
        : granularity === 'daily' && tempSeriesMode === 'low'
          ? reading.tempLow
          : reading.tempHigh;
      return raw !== null ? convertTemp(raw, temperatureUnit) : null;
    }
    if (targetMetric === 'precipitation') return reading.precip;
    if (targetMetric === 'wind') {
      const raw = series === 'secondary' ? reading.gusts : reading.wind;
      return raw !== null ? convertWind(raw, windUnit) : null;
    }
    if (targetMetric === 'clouds') return reading.clouds;
    return reading.pressure;
  };

  // Per-step consensus, spread, and agreement metrics
  const stepStats = useMemo(() => {
    return steps.map((step) => {
      const primaryVals = finiteValues(
        activeSelection.map((key) => getMetricDisplayValue(step.models[key], metric, 'primary'))
      );
      const tempHighC = finiteValues(activeSelection.map((key) => step.models[key].tempHigh));
      const precipVals = finiteValues(activeSelection.map((key) => step.models[key].precip));
      const wetVotes = precipVals.filter((v) => v >= (granularity === 'daily' ? 0.5 : 0.2)).length;
      const wetRatio = precipVals.length ? wetVotes / precipVals.length : 0;
      const precipAgreement = precipVals.length > 1
        ? Math.max(wetRatio, 1 - wetRatio) * 100
        : null;

      const tempSpreadC = tempHighC.length > 1
        ? Math.max(...tempHighC) - Math.min(...tempHighC)
        : null;

      const metricMean = average(primaryVals);
      const metricMin = primaryVals.length ? Math.min(...primaryVals) : null;
      const metricMax = primaryVals.length ? Math.max(...primaryVals) : null;
      const metricSpread = metricMin !== null && metricMax !== null && primaryVals.length > 1
        ? metricMax - metricMin
        : null;

      let stepAgreement: number | null = null;
      if (activeSelection.length > 1 && tempSpreadC !== null) {
        const tempScore = Math.max(0, Math.min(100, 100 - tempSpreadC * 14));
        const hasAnyRainSignal = precipVals.some((v) => v >= (granularity === 'daily' ? 0.5 : 0.2));
        stepAgreement = hasAnyRainSignal && precipAgreement !== null
          ? Math.round(tempScore * 0.65 + precipAgreement * 0.35)
          : Math.round(tempScore);
      }

      return {
        participantCount: tempHighC.length,
        metricMean,
        metricMin,
        metricMax,
        metricSpread,
        tempSpreadC,
        precipMean: average(precipVals),
        precipMax: precipVals.length ? Math.max(...precipVals) : null,
        wetVotes,
        precipCount: precipVals.length,
        wetRatio,
        stepAgreement
      };
    });
  }, [activeSelection, granularity, metric, steps, tempSeriesMode, temperatureUnit, windUnit]);

  // Period-wide Agreement & Spread Dashboard summary
  const periodSummary = useMemo(() => {
    const isSingle = activeSelection.length <= 1;
    const validAgreements = finiteValues(stepStats.map((s) => s.stepAgreement));
    const overallAgreement = isSingle || !validAgreements.length
      ? null
      : Math.round(average(validAgreements)!);

    const tempSpreadsC = finiteValues(stepStats.map((s) => s.tempSpreadC));
    const meanTempSpreadC = average(tempSpreadsC);
    const maxTempSpreadC = tempSpreadsC.length ? Math.max(...tempSpreadsC) : null;

    // Peak divergence step for the active metric
    let peakStepIndex = -1;
    let peakSpread = -1;
    stepStats.forEach((stat, idx) => {
      if (stat.metricSpread !== null && stat.metricSpread > peakSpread) {
        peakSpread = stat.metricSpread;
        peakStepIndex = idx;
      }
    });

    // Rainfall period consensus across active models (sum over visible steps)
    const modelRainTotals = activeSelection
      .map((key) => {
        const vals = finiteValues(steps.map((step) => step.models[key].precip));
        return vals.length ? vals.reduce((sum, v) => sum + v, 0) : null;
      })
      .filter((v): v is number => v !== null);
    const modelsWithRain = modelRainTotals.filter((total) => total >= 0.5).length;
    const minRainTotal = modelRainTotals.length ? Math.min(...modelRainTotals) : null;
    const maxRainTotal = modelRainTotals.length ? Math.max(...modelRainTotals) : null;

    return {
      isSingle,
      overallAgreement,
      tier: agreementTier(overallAgreement),
      meanTempSpread: meanTempSpreadC !== null ? convertTempDelta(meanTempSpreadC, temperatureUnit) : null,
      maxTempSpread: maxTempSpreadC !== null ? convertTempDelta(maxTempSpreadC, temperatureUnit) : null,
      peakStepIndex,
      peakSpread: peakSpread >= 0 ? peakSpread : null,
      modelsWithRain,
      rainParticipantModels: modelRainTotals.length,
      minRainTotal,
      maxRainTotal
    };
  }, [activeSelection, stepStats, steps, temperatureUnit]);

  // Chart geometry & nice Y-axis scale
  const chartLayout = useMemo(() => {
    const stepSpacing = granularity === 'daily'
      ? (steps.length > 11 ? 56 : steps.length > 8 ? 68 : 88)
      : 56;
    const chartLeft = 56;
    const chartRightPad = 28;
    const width = Math.max(660, chartLeft + chartRightPad + Math.max(1, steps.length - 1) * stepSpacing);
    const chartRight = width - chartRightPad;
    const chartTop = 22;
    const chartBottom = 204;
    const height = 258;

    const allChartValues: number[] = [];
    steps.forEach((step) => {
      activeSelection.forEach((key) => {
        const primary = getMetricDisplayValue(step.models[key], metric, 'primary');
        if (primary !== null) allChartValues.push(primary);
        if (metric === 'temperature' && granularity === 'daily' && tempSeriesMode === 'both') {
          const secondary = getMetricDisplayValue(step.models[key], metric, 'secondary');
          if (secondary !== null) allChartValues.push(secondary);
        }
      });
    });

    const rawMin = allChartValues.length ? Math.min(...allChartValues) : 0;
    const rawMax = allChartValues.length ? Math.max(...allChartValues) : 10;
    const scale = metric === 'clouds'
      ? { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] }
      : computeNiceScale(rawMin, rawMax, {
          clampZero: metric === 'precipitation' || metric === 'wind',
          minSpan: metric === 'pressure' ? 8 : metric === 'precipitation' ? 2 : 4,
          tickCount: 5
        });

    const range = Math.max(0.5, scale.max - scale.min);
    const xFor = (index: number) =>
      steps.length <= 1
        ? (chartLeft + chartRight) / 2
        : chartLeft + index * ((chartRight - chartLeft) / (steps.length - 1));
    const yFor = (value: number) =>
      chartTop + ((scale.max - value) / range) * (chartBottom - chartTop);

    return { width, height, chartLeft, chartRight, chartTop, chartBottom, scale, xFor, yFor };
  }, [activeSelection, granularity, metric, steps, tempSeriesMode, temperatureUnit, windUnit]);

  const buildPath = (key: WeatherModelKey, series: 'primary' | 'secondary' = 'primary') => {
    let open = false;
    return steps.map((step, idx) => {
      const value = getMetricDisplayValue(step.models[key], metric, series);
      if (value === null) {
        open = false;
        return '';
      }
      const cmd = open ? 'L' : 'M';
      open = true;
      return `${cmd} ${chartLayout.xFor(idx).toFixed(1)} ${chartLayout.yFor(value).toFixed(1)}`;
    }).join(' ');
  };

  const consensusPath = useMemo(() => {
    if (activeSelection.length <= 1 || metric === 'precipitation') return '';
    let open = false;
    return stepStats.map((stat, idx) => {
      if (stat.metricMean === null) {
        open = false;
        return '';
      }
      const cmd = open ? 'L' : 'M';
      open = true;
      return `${cmd} ${chartLayout.xFor(idx).toFixed(1)} ${chartLayout.yFor(stat.metricMean).toFixed(1)}`;
    }).join(' ');
  }, [activeSelection.length, chartLayout, metric, stepStats]);

  // Shaded min-max spread envelope polygons (split across null gaps)
  const envelopePaths = useMemo(() => {
    if (activeSelection.length <= 1 || metric === 'precipitation') return [];
    const segments: Array<Array<{ x: number; yMax: number; yMin: number }>> = [];
    let currentSegment: Array<{ x: number; yMax: number; yMin: number }> = [];
    stepStats.forEach((stat, idx) => {
      if (stat.metricMin !== null && stat.metricMax !== null && stat.participantCount > 1) {
        currentSegment.push({
          x: chartLayout.xFor(idx),
          yMax: chartLayout.yFor(stat.metricMax),
          yMin: chartLayout.yFor(stat.metricMin)
        });
      } else if (currentSegment.length) {
        segments.push(currentSegment);
        currentSegment = [];
      }
    });
    if (currentSegment.length) segments.push(currentSegment);
    return segments
      .filter((seg) => seg.length >= 2)
      .map((seg) => {
        const top = seg.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.yMax.toFixed(1)}`).join(' ');
        const bottom = [...seg].reverse().map((p) => `L ${p.x.toFixed(1)} ${p.yMin.toFixed(1)}`).join(' ');
        return `${top} ${bottom} Z`;
      });
  }, [activeSelection.length, chartLayout, metric, stepStats]);

  const formatMetricValue = (value: number | null, targetMetric: ComparisonMetric = metric): string => {
    if (value === null) return '—';
    if (targetMetric === 'temperature') return `${Math.round(value)}°`;
    if (targetMetric === 'precipitation') return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${mmLabel}`;
    if (targetMetric === 'wind') return `${Math.round(value)} ${windLabel}`;
    if (targetMetric === 'clouds') return `${Math.round(value)}${pctSign}`;
    return `${Math.round(value)} ${hpaShort}`;
  };

  const formatTickValue = (value: number): string => {
    if (metric === 'temperature') return `${Math.round(value)}°`;
    if (metric === 'precipitation') return Number.isInteger(value) ? `${value}` : value.toFixed(1);
    if (metric === 'wind') return `${Math.round(value)}`;
    if (metric === 'clouds') return `${Math.round(value)}${pctSign}`;
    return `${Math.round(value)}`;
  };

  const formatSpread = (spread: number | null, targetMetric: ComparisonMetric = metric): string => {
    if (spread === null) return '—';
    if (targetMetric === 'temperature') return `${spread.toFixed(1)}°`;
    if (targetMetric === 'precipitation') return `${spread.toFixed(1)} ${mmLabel}`;
    if (targetMetric === 'wind') return `${Math.round(spread)} ${windLabel}`;
    if (targetMetric === 'clouds') return `${Math.round(spread)}${pctSign}`;
    return `${spread.toFixed(1)} ${hpaShort}`;
  };

  const isOutlierValue = (value: number | null, mean: number | null): boolean => {
    if (value === null || mean === null || activeSelection.length < 3) return false;
    const diff = Math.abs(value - mean);
    if (metric === 'temperature') return diff >= convertTempDelta(3, temperatureUnit);
    if (metric === 'precipitation') return diff >= (granularity === 'daily' ? 8 : 3);
    if (metric === 'wind') return diff >= convertWind(16, windUnit);
    if (metric === 'clouds') return diff >= 35;
    return diff >= 4;
  };

  const chooseAll = () => {
    if (workspaceMode === 'compare') onComparisonModelsChange(MODEL_KEYS);
    else onCustomBlendModelsChange(MODEL_KEYS);
  };

  const resetSelection = () => {
    if (workspaceMode === 'compare') onComparisonModelsChange(weatherModels.slice(0, 2).map((model) => model.key));
    else onCustomBlendModelsChange([weatherModels[0].key]);
  };

  const applyModelsToSite = (keys: WeatherModelKey[]) => {
    if (onApplySelection) {
      onApplySelection(keys);
    } else if (keys.length === 1) {
      onSelectModel(keys[0]);
    } else if (keys.length === weatherModels.length) {
      onSelectModel('blend');
    } else {
      onSelectModel('custom');
    }
  };

  // Site-wide active forecast model keys (mirrors App.tsx forecastSource)
  const siteActiveKeys = useMemo<WeatherModelKey[]>(() => {
    if (selectedModel === 'blend') return MODEL_KEYS;
    if (selectedModel === 'custom') return customBlendModels;
    return [selectedModel];
  }, [customBlendModels, selectedModel]);

  const isAllSiteModelsActive = selectedModel === 'blend';

  const toggleSiteModelFromTable = (key: WeatherModelKey) => {
    if (isAllSiteModelsActive) {
      // Starting from all models: 1 click activates this model; subsequent clicks add/remove more models
      applyModelsToSite([key]);
      return;
    }
    if (siteActiveKeys.includes(key)) {
      const remaining = siteActiveKeys.filter((item) => item !== key);
      // Unchecking the last active single model restores all models automatically
      applyModelsToSite(remaining.length ? remaining : MODEL_KEYS);
      return;
    }
    applyModelsToSite([...siteActiveKeys, key]);
  };

  const siteSourceLabel = useMemo(() => {
    if (isAllSiteModelsActive) return t.allModels;
    if (siteActiveKeys.length === 1) {
      const model = weatherModels.find((item) => item.key === siteActiveKeys[0]);
      return model ? `${model.label} (${language === 'ar' ? model.nameAr : model.nameEn})` : t.blend;
    }
    return language === 'ar'
      ? `${t.customBlend} (${siteActiveKeys.length})`
      : `${t.customBlend} (${siteActiveKeys.length})`;
  }, [isAllSiteModelsActive, language, siteActiveKeys, t.allModels, t.blend, t.customBlend]);

  const isComparisonSelectionApplied = useMemo(() => {
    if (activeSelection.length !== siteActiveKeys.length) return false;
    return activeSelection.every((key) => siteActiveKeys.includes(key));
  }, [activeSelection, siteActiveKeys]);

  const jumpToStep = (index: number) => {
    if (index < 0 || index >= steps.length) return;
    setActiveStepIndex(index);
    const colEl = tableScrollRef.current?.querySelector<HTMLElement>(`[data-step-col="${index}"]`);
    colEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  };

  // External reference daily lookup (Visual Crossing / WeatherAPI) when available
  const externalDailyRows = useMemo(() => {
    if (granularity !== 'daily' || !externalSources) return [];
    const list: Array<{ id: string; label: string; color: string; byDate: Map<string, ExternalWeatherData['daily'][number]> }> = [];
    if (externalSources.visualCrossing?.daily?.length) {
      const map = new Map<string, ExternalWeatherData['daily'][number]>();
      externalSources.visualCrossing.daily.forEach((d) => map.set(d.date.slice(0, 10), d));
      list.push({ id: 'visualCrossing', label: 'Visual Crossing', color: '#63f2bb', byDate: map });
    }
    if (externalSources.weatherApiCom?.daily?.length) {
      const map = new Map<string, ExternalWeatherData['daily'][number]>();
      externalSources.weatherApiCom.daily.forEach((d) => map.set(d.date.slice(0, 10), d));
      list.push({ id: 'weatherApiCom', label: 'WeatherAPI', color: '#c5a3ff', byDate: map });
    }
    return list;
  }, [externalSources, granularity]);

  const customCurrentAverage = average(activeSelection.map((key) => currentModels[key]));

  const metricTabs: Array<{ key: ComparisonMetric; label: string; icon: ReactNode; unit: string }> = [
    {
      key: 'temperature',
      label: language === 'ar' ? 'الحرارة' : 'Temperature',
      icon: <FiThermometer />,
      unit: temperatureUnit === 'c' ? '°م' : '°F'
    },
    {
      key: 'precipitation',
      label: language === 'ar' ? 'الأمطار والثلوج' : 'Rain & Snow',
      icon: <FiCloudRain />,
      unit: mmLabel
    },
    {
      key: 'wind',
      label: language === 'ar' ? 'الرياح' : 'Wind',
      icon: <FiWind />,
      unit: windLabel
    },
    {
      key: 'clouds',
      label: language === 'ar' ? 'الغيوم' : 'Clouds',
      icon: <FiCloud />,
      unit: pctSign
    },
    {
      key: 'pressure',
      label: language === 'ar' ? 'الضغط الجوي' : 'Pressure',
      icon: <FiActivity />,
      unit: hpaShort
    }
  ];

  const activeMetricMeta = metricTabs.find((item) => item.key === metric)!;

  return (
    <div className="model-pro-layout">
      {/* Workspace Mode Tabs (valid ARIA tablist/tab) */}
      <div className="model-workspace-tabs" role="tablist" aria-label={t.models}>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceMode === 'compare'}
          className={workspaceMode === 'compare' ? 'active' : ''}
          onClick={() => setWorkspaceMode('compare')}
        >
          <FiBarChart2 /> {t.customComparison}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspaceMode === 'blend'}
          className={workspaceMode === 'blend' ? 'active' : ''}
          onClick={() => setWorkspaceMode('blend')}
        >
          <FiLayers /> {t.customBlend}
        </button>
      </div>

      {/* Model Selector & Controls */}
      <div className="model-builder">
        <div className="model-builder-heading">
          <div>
            <strong>{workspaceMode === 'compare' ? t.customComparison : t.customBlend}</strong>
            <span>
              {language === 'ar'
                ? workspaceMode === 'compare'
                  ? 'اختر نموذجين أو أكثر للمقارنة التفصيلية بالرسم والجدول'
                  : 'اختر النماذج الداخلة في التجميع المخصص لتوقعات الموقع'
                : workspaceMode === 'compare'
                  ? 'Select two or more global models to compare in chart and table views'
                  : 'Select models to include in your custom forecast blend'}
            </span>
          </div>
          <div className="builder-actions">
            <button type="button" onClick={chooseAll}>{t.selectAll}</button>
            <button type="button" onClick={resetSelection}>
              <FiRotateCcw /> {t.resetSelection}
            </button>
          </div>
        </div>

        <div className="model-checks">
          {weatherModels.map((model) => {
            const checked = activeSelection.includes(model.key);
            const runCode = formatRunCycleCode(modelRunTimes?.[model.key]);
            const runTitle = formatRunTooltip(modelRunTimes?.[model.key], timezone, language);
            const daysText = formatDaysCount(actualModelDays[model.key], language);
            const resText = language === 'ar' ? model.resolutionAr : model.resolutionEn;
            return (
              <label
                className={checked ? 'checked' : ''}
                key={`builder-${workspaceMode}-${model.key}`}
                title={runTitle}
              >
                <div className="model-check-top">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => workspaceMode === 'compare'
                      ? onComparisonModelsChange(toggleModel(model.key, comparisonModels, 2))
                      : onCustomBlendModelsChange(toggleModel(model.key, customBlendModels, 1))}
                  />
                  <i className="model-color-dot" style={{ background: model.color }} />
                  <CountryFlag countryCode={model.countryCode} label={language === 'ar' ? model.nameAr : model.nameEn} />
                  <span className="model-check-names">
                    <b>{model.label}</b>
                    <small>{language === 'ar' ? model.nameAr : model.nameEn}</small>
                  </span>
                </div>
                <div className="model-check-meta">
                  <span>{daysText}</span>
                  <span>{resText}</span>
                  {runCode && (
                    <span className="model-run-pill">
                      {language === 'ar' ? <>دورة <bdi dir="ltr">{runCode}</bdi></> : <><bdi dir="ltr">{runCode}</bdi> run</>}
                    </span>
                  )}
                </div>
              </label>
            );
          })}
        </div>

        <div className="model-controls-bar">
          {workspaceMode === 'compare' && (
            <div className="range-switch" role="group" aria-label={language === 'ar' ? 'الدقة الزمنية' : 'Time interval'}>
              {([
                { key: 'daily' as const, label: language === 'ar' ? 'يومي' : 'Daily' },
                { key: '3h' as const, label: language === 'ar' ? 'كل ٣ ساعات' : '3-Hourly' },
                { key: 'hourly' as const, label: language === 'ar' ? 'ساعي' : 'Hourly' }
              ]).map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={granularity === option.key ? 'active' : ''}
                  onClick={() => setGranularity(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}

          <div className="range-switch" role="group" aria-label={language === 'ar' ? 'المدى الزمني' : 'Forecast range'}>
            <button
              type="button"
              className={comparisonRange === 'common' ? 'active' : ''}
              onClick={() => onComparisonRangeChange('common')}
            >
              {t.commonPeriod}
            </button>
            <button
              type="button"
              className={comparisonRange === 'full' ? 'active' : ''}
              onClick={() => onComparisonRangeChange('full')}
            >
              {t.fullPeriod}
            </button>
          </div>

          {workspaceMode === 'compare' && (
            <div className="range-switch" role="group" aria-label={language === 'ar' ? 'طريقة العرض' : 'Display mode'}>
              <button
                type="button"
                className={displayMode === 'both' ? 'active' : ''}
                onClick={() => setDisplayMode('both')}
              >
                {language === 'ar' ? 'الرسم والجدول' : 'Both'}
              </button>
              <button
                type="button"
                className={displayMode === 'table' ? 'active' : ''}
                onClick={() => setDisplayMode('table')}
              >
                <FiGrid /> {language === 'ar' ? 'الجدول' : 'Table'}
              </button>
              <button
                type="button"
                className={displayMode === 'chart' ? 'active' : ''}
                onClick={() => setDisplayMode('chart')}
              >
                <FiTrendingUp /> {language === 'ar' ? 'الرسم' : 'Chart'}
              </button>
            </div>
          )}

          {workspaceMode === 'blend' && (
            <button
              type="button"
              className="apply-blend"
              onClick={() => applyModelsToSite(customBlendModels)}
            >
              <FiLayers /> {t.apply}
            </button>
          )}
        </div>
      </div>

      {/* Scientific Period Agreement & Spread Dashboard */}
      <div className="model-kpi-grid">
        <article className={`model-kpi-card kpi-agreement tier-${periodSummary.tier}`}>
          <div
            className="agreement-ring"
            style={{
              '--agreement': `${(periodSummary.overallAgreement ?? 0) * 3.6}deg`
            } as React.CSSProperties}
          >
            <strong>
              {periodSummary.overallAgreement === null ? '—' : `${periodSummary.overallAgreement}${pctSign}`}
            </strong>
          </div>
          <div>
            <small>{language === 'ar' ? 'درجة التوافق للفترة' : 'Period agreement level'}</small>
            <strong>
              {periodSummary.isSingle
                ? t.confidenceSingle
                : periodSummary.overallAgreement === null
                  ? t.unavailable
                  : periodSummary.tier === 'high'
                    ? t.confidenceHigh
                    : periodSummary.tier === 'medium'
                      ? t.confidenceMedium
                      : t.confidenceLow}
            </strong>
            <span>
              {periodSummary.isSingle
                ? (language === 'ar' ? 'اختر نموذجين على الأقل لحساب التوافق' : 'Select at least 2 models for agreement')
                : (language === 'ar' ? 'محسوب من تقارب الحرارة وهطول الفترة المختارة' : 'Derived from period temperature & rain convergence')}
            </span>
          </div>
        </article>

        <article className="model-kpi-card">
          <span className="kpi-icon"><FiThermometer /></span>
          <div>
            <small>{language === 'ar' ? 'التشتت الحراري' : 'Temperature spread'}</small>
            <strong>
              {periodSummary.meanTempSpread === null
                ? '—'
                : `${language === 'ar' ? 'متوسط' : 'Avg'} ${periodSummary.meanTempSpread.toFixed(1)}°`}
            </strong>
            <span>
              {periodSummary.maxTempSpread === null
                ? (language === 'ar' ? 'يتطلب نموذجين فأكثر' : 'Requires 2+ models')
                : `${language === 'ar' ? 'أقصى فارق:' : 'Max spread:'} ${periodSummary.maxTempSpread.toFixed(1)}°`}
            </span>
          </div>
        </article>

        <article className="model-kpi-card">
          <span className="kpi-icon"><FiCloudRain /></span>
          <div>
            <small>{language === 'ar' ? 'اتفاق الهطول للفترة' : 'Period rain consensus'}</small>
            <strong>
              {periodSummary.rainParticipantModels === 0
                ? '—'
                : periodSummary.modelsWithRain === 0
                  ? (language === 'ar' ? 'اتفاق على الجفاف' : 'Dry consensus')
                  : `${periodSummary.modelsWithRain} / ${periodSummary.rainParticipantModels} ${language === 'ar' ? 'نماذج' : 'models'}`}
            </strong>
            <span>
              {periodSummary.minRainTotal !== null && periodSummary.maxRainTotal !== null && periodSummary.maxRainTotal >= 0.5
                ? `${language === 'ar' ? 'المجموع المتوقع:' : 'Total range:'} ${periodSummary.minRainTotal.toFixed(1)}–${periodSummary.maxRainTotal.toFixed(1)} ${mmLabel}`
                : (language === 'ar' ? 'لا توجد مؤشرات هطول مؤثرة' : 'No notable rainfall signal')}
            </span>
          </div>
        </article>

        <article className="model-kpi-card">
          <span className="kpi-icon kpi-warn"><FiAlertTriangle /></span>
          <div>
            <small>{language === 'ar' ? 'أعلى نقطة اختلاف' : 'Peak divergence'}</small>
            {periodSummary.peakStepIndex >= 0 && steps[periodSummary.peakStepIndex] ? (
              <>
                <strong>{formatSpread(periodSummary.peakSpread)}</strong>
                <button
                  type="button"
                  className="kpi-jump-btn"
                  onClick={() => jumpToStep(periodSummary.peakStepIndex)}
                >
                  {steps[periodSummary.peakStepIndex].shortLabel}
                  {steps[periodSummary.peakStepIndex].subLabel ? ` · ${steps[periodSummary.peakStepIndex].subLabel}` : ''}
                </button>
              </>
            ) : (
              <>
                <strong>—</strong>
                <span>{language === 'ar' ? 'لا يوجد تباين قابل للقياس' : 'No measurable spread'}</span>
              </>
            )}
          </div>
        </article>
      </div>

      {/* Current-hour Quick Readings Strip */}
      <div className="model-now-strip" aria-label={language === 'ar' ? 'قراءة الساعة الحالية للنماذج' : 'Current hour model readings'}>
        <span className="now-strip-title">
          {language === 'ar' ? 'حرارة الساعة الحالية:' : 'Current hour:'}
        </span>
        {workspaceMode === 'blend' && (
          <span className="now-pill now-pill-blend">
            <FiLayers />
            <b>{t.customBlend}</b>
            <strong>
              {customCurrentAverage === null ? '—' : `${Math.round(convertTemp(customCurrentAverage, temperatureUnit))}°`}
            </strong>
          </span>
        )}
        {activeModels.map((model) => {
          const isHighlighted = highlightedModel === model.key;
          const isSiteSource = !isAllSiteModelsActive && siteActiveKeys.includes(model.key);
          const tempVal = currentModels[model.key];
          return (
            <button
              type="button"
              key={`now-${model.key}`}
              className={`now-pill ${isHighlighted ? 'highlighted' : ''} ${isSiteSource ? 'site-active' : ''}`}
              onClick={() => setHighlightedModel((cur) => cur === model.key ? null : model.key)}
              title={language === 'ar' ? 'اضغط لتمييز خط هذا النموذج في الرسم' : 'Click to highlight this model line'}
            >
              <i style={{ background: model.color }} />
              <CountryFlag countryCode={model.countryCode} label={model.label} />
              <b>{model.label}</b>
              <strong>{tempVal === null ? '—' : `${Math.round(convertTemp(tempVal, temperatureUnit))}°`}</strong>
            </button>
          );
        })}
      </div>

      {/* Variable / Metric Switcher (Compare Mode) */}
      {workspaceMode === 'compare' && (
        <div className="model-metric-bar">
          <div className="metric-tabs" role="group" aria-label={language === 'ar' ? 'العنصر الجوي للمقارنة' : 'Comparison variable'}>
            {metricTabs.map((item) => (
              <button
                key={item.key}
                type="button"
                className={metric === item.key ? 'active' : ''}
                onClick={() => setMetric(item.key)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </div>

          {metric === 'temperature' && granularity === 'daily' && (
            <div className="range-switch temp-subswitch" role="group" aria-label={language === 'ar' ? 'نوع درجة الحرارة' : 'Temperature series'}>
              <button type="button" className={tempSeriesMode === 'high' ? 'active' : ''} onClick={() => setTempSeriesMode('high')}>
                {t.high}
              </button>
              <button type="button" className={tempSeriesMode === 'low' ? 'active' : ''} onClick={() => setTempSeriesMode('low')}>
                {t.low}
              </button>
              <button type="button" className={tempSeriesMode === 'both' ? 'active' : ''} onClick={() => setTempSeriesMode('both')}>
                {language === 'ar' ? 'كلاهما' : 'Both'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Interactive Multi-Model SVG Chart */}
      {(workspaceMode === 'blend' || displayMode === 'both' || displayMode === 'chart') && (
        <section className="model-graph-pro" aria-label={language === 'ar' ? 'رسم مقارنة النماذج التفاعلي' : 'Interactive weather model comparison chart'}>
          <header className="graph-heading">
            <div>
              <strong>
                {activeMetricMeta.label}
                {metric === 'temperature' && granularity === 'daily'
                  ? ` — ${tempSeriesMode === 'high' ? t.high : tempSeriesMode === 'low' ? t.low : (language === 'ar' ? 'العظمى والصغرى' : 'High & Low')}`
                  : ''}
              </strong>
              <span>
                {comparisonRange === 'common' ? t.commonPeriod : t.fullPeriod}
                {' · '}
                {granularity === 'daily'
                  ? formatDaysCount(steps.length, language)
                  : `${steps.length} ${language === 'ar' ? 'خطوة زمنية' : 'time steps'}`}
              </span>
            </div>

            <div className="graph-legend-pro" aria-label={language === 'ar' ? 'دليل ألوان النماذج' : 'Model color legend'}>
              {activeModels.map((model) => (
                <button
                  type="button"
                  key={`legend-${model.key}`}
                  className={`legend-pill ${highlightedModel === model.key ? 'active' : ''} ${highlightedModel && highlightedModel !== model.key ? 'dimmed' : ''}`}
                  onMouseEnter={() => setHighlightedModel(model.key)}
                  onMouseLeave={() => setHighlightedModel(null)}
                  onClick={() => setHighlightedModel((cur) => cur === model.key ? null : model.key)}
                >
                  <i style={{ background: model.color }} />
                  <span>{model.label}</span>
                </button>
              ))}
              {activeSelection.length > 1 && metric !== 'precipitation' && (
                <span className="legend-static">
                  <em className="legend-dash" />
                  {language === 'ar' ? 'المتوسط' : 'Mean'}
                </span>
              )}
              {activeSelection.length > 1 && metric === 'precipitation' && (
                <span className="legend-static">
                  <em className="legend-rain-grad" />
                  {language === 'ar' ? 'عمق اللون = اتفاق الهطول' : 'Bar depth = rain agreement'}
                </span>
              )}
            </div>
          </header>

          {steps.length ? (
            <>
              {/* Chart Canvas always LTR so chronological X-axis & SVG coordinates match 100% in Arabic & English */}
              <div className="graph-scroll-wrap" dir="ltr">
                <svg
                  className="model-svg-pro"
                  viewBox={`0 0 ${chartLayout.width} ${chartLayout.height}`}
                  style={{ minWidth: `${chartLayout.width}px` }}
                  role="img"
                  aria-label={`${activeMetricMeta.label} (${activeMetricMeta.unit})`}
                >
                  {/* Day/Night subtle shading in 3h & hourly modes */}
                  {granularity !== 'daily' && steps.map((step, idx) => {
                    const xCenter = chartLayout.xFor(idx);
                    const prevX = idx > 0 ? chartLayout.xFor(idx - 1) : chartLayout.chartLeft;
                    const nextX = idx < steps.length - 1 ? chartLayout.xFor(idx + 1) : chartLayout.chartRight;
                    const x0 = idx === 0 ? chartLayout.chartLeft : (prevX + xCenter) / 2;
                    const x1 = idx === steps.length - 1 ? chartLayout.chartRight : (xCenter + nextX) / 2;
                    return (
                      <g key={`band-${step.id}`}>
                        <rect
                          x={x0}
                          y={chartLayout.chartTop}
                          width={Math.max(0, x1 - x0)}
                          height={chartLayout.chartBottom - chartLayout.chartTop}
                          fill={step.isNight ? 'rgba(2, 12, 24, 0.34)' : 'rgba(255, 224, 130, 0.035)'}
                        />
                        {step.isNewDay && idx > 0 && (
                          <line
                            x1={x0}
                            x2={x0}
                            y1={chartLayout.chartTop}
                            y2={chartLayout.chartBottom}
                            stroke="rgba(255,255,255,0.14)"
                            strokeDasharray="3 4"
                          />
                        )}
                      </g>
                    );
                  })}

                  {/* Y-axis horizontal gridlines & clean non-colliding tick labels */}
                  {chartLayout.scale.ticks.map((tick) => {
                    const y = chartLayout.yFor(tick);
                    return (
                      <g key={`tick-${tick}`}>
                        <line
                          x1={chartLayout.chartLeft}
                          x2={chartLayout.chartRight}
                          y1={y}
                          y2={y}
                          className="grid-line"
                        />
                        <text
                          x={chartLayout.chartLeft - 8}
                          y={y + 4}
                          className="axis-label"
                          textAnchor="end"
                        >
                          {formatTickValue(tick)}
                        </text>
                      </g>
                    );
                  })}

                  {/* Unit tag at top of Y-axis */}
                  <text
                    x={chartLayout.chartLeft - 8}
                    y={12}
                    className="axis-unit-label"
                    textAnchor="end"
                  >
                    {activeMetricMeta.unit}
                  </text>

                  {/* Uncertainty min-max shaded band */}
                  {envelopePaths.map((d, idx) => (
                    <path
                      key={`env-${idx}`}
                      d={d}
                      fill="rgba(100, 216, 255, 0.11)"
                      stroke="none"
                    />
                  ))}

                  {/* Precipitation agreement-shaded vertical bars (Meteoblue style) */}
                  {metric === 'precipitation' && steps.map((step, idx) => {
                    const stat = stepStats[idx];
                    if (stat.precipMax === null || stat.precipMax <= 0) return null;
                    const x = chartLayout.xFor(idx);
                    const barWidth = Math.min(26, Math.max(12, (chartLayout.chartRight - chartLayout.chartLeft) / Math.max(1, steps.length) * 0.48));
                    const yMax = chartLayout.yFor(stat.precipMax);
                    const yMean = chartLayout.yFor(stat.precipMean ?? 0);
                    const baseY = chartLayout.chartBottom;
                    const agreeAlpha = 0.28 + stat.wetRatio * 0.62;
                    return (
                      <g key={`rain-bar-${step.id}`}>
                        {/* Max envelope bar */}
                        <rect
                          x={x - barWidth / 2}
                          y={yMax}
                          width={barWidth}
                          height={Math.max(1.5, baseY - yMax)}
                          rx="4"
                          fill="rgba(100, 216, 255, 0.16)"
                          stroke="rgba(100, 216, 255, 0.35)"
                          strokeWidth="1"
                        />
                        {/* Mean bar with depth proportional to model agreement */}
                        {(stat.precipMean ?? 0) > 0 && (
                          <rect
                            x={x - barWidth / 2 + 2}
                            y={yMean}
                            width={Math.max(4, barWidth - 4)}
                            height={Math.max(2, baseY - yMean)}
                            rx="3"
                            fill={`rgba(58, 184, 255, ${agreeAlpha.toFixed(2)})`}
                          />
                        )}
                      </g>
                    );
                  })}

                  {/* Consensus dashed mean line */}
                  {consensusPath && (
                    <path
                      d={consensusPath}
                      fill="none"
                      stroke="rgba(255, 255, 255, 0.85)"
                      strokeWidth="2"
                      strokeDasharray="5 4"
                      strokeLinecap="round"
                    />
                  )}

                  {/* Per-model curves & markers */}
                  {activeModels.map((model) => {
                    const dimmed = highlightedModel !== null && highlightedModel !== model.key;
                    const focused = highlightedModel === model.key;
                    const primaryD = metric !== 'precipitation' ? buildPath(model.key, 'primary') : '';
                    const secondaryD = metric === 'temperature' && granularity === 'daily' && tempSeriesMode === 'both'
                      ? buildPath(model.key, 'secondary')
                      : '';
                    return (
                      <g
                        key={`series-${model.key}`}
                        style={{ opacity: dimmed ? 0.18 : 1, transition: 'opacity 160ms ease' }}
                      >
                        {secondaryD && (
                          <path
                            d={secondaryD}
                            fill="none"
                            stroke={model.color}
                            strokeWidth={focused ? 2.4 : 1.7}
                            strokeDasharray="4 4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            opacity="0.72"
                          />
                        )}
                        {primaryD && (
                          <path
                            d={primaryD}
                            fill="none"
                            stroke={model.color}
                            strokeWidth={focused ? 3.2 : 2.3}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        )}
                        {steps.map((step, idx) => {
                          const val = getMetricDisplayValue(step.models[model.key], metric, 'primary');
                          if (val === null) return null;
                          const isActiveCol = idx === safeActiveIndex;
                          return (
                            <circle
                              key={`pt-${model.key}-${step.id}`}
                              cx={chartLayout.xFor(idx)}
                              cy={chartLayout.yFor(val)}
                              r={isActiveCol ? 5 : focused ? 3.8 : metric === 'precipitation' ? 3.2 : 2.7}
                              fill={model.color}
                              stroke={isActiveCol ? '#ffffff' : 'rgba(5, 18, 30, 0.92)'}
                              strokeWidth={isActiveCol ? 2 : 1.2}
                            />
                          );
                        })}
                      </g>
                    );
                  })}

                  {/* Active vertical crosshair */}
                  {safeActiveIndex >= 0 && (
                    <line
                      x1={chartLayout.xFor(safeActiveIndex)}
                      x2={chartLayout.xFor(safeActiveIndex)}
                      y1={chartLayout.chartTop}
                      y2={chartLayout.chartBottom}
                      stroke="rgba(100, 216, 255, 0.72)"
                      strokeWidth="1.5"
                      strokeDasharray="3 3"
                    />
                  )}

                  {/* X-axis tick labels rendered directly inside SVG at exact xFor(index) — 0px drift in RTL & LTR */}
                  {steps.map((step, idx) => {
                    const x = chartLayout.xFor(idx);
                    const isActiveCol = idx === safeActiveIndex;
                    return (
                      <g key={`xlabel-${step.id}`} className={isActiveCol ? 'x-tick active' : 'x-tick'}>
                        <text
                          x={x}
                          y={chartLayout.chartBottom + 19}
                          textAnchor="middle"
                          className="x-axis-main"
                        >
                          {step.shortLabel}
                        </text>
                        {step.subLabel && (
                          <text
                            x={x}
                            y={chartLayout.chartBottom + 35}
                            textAnchor="middle"
                            className="x-axis-sub"
                          >
                            {step.subLabel}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Full-column interactive hit areas (solves overlapping point occlusion completely!) */}
                  {steps.map((step, idx) => {
                    const x = chartLayout.xFor(idx);
                    const prevX = idx > 0 ? chartLayout.xFor(idx - 1) : chartLayout.chartLeft;
                    const nextX = idx < steps.length - 1 ? chartLayout.xFor(idx + 1) : chartLayout.chartRight;
                    const left = idx === 0 ? Math.max(chartLayout.chartLeft - 14, x - (nextX - x) / 2) : (prevX + x) / 2;
                    const right = idx === steps.length - 1 ? Math.min(chartLayout.width, x + (x - prevX) / 2) : (x + nextX) / 2;
                    return (
                      <rect
                        key={`hit-${step.id}`}
                        x={left}
                        y={chartLayout.chartTop}
                        width={Math.max(16, right - left)}
                        height={chartLayout.height - chartLayout.chartTop}
                        fill="transparent"
                        className="chart-col-hit"
                        role="button"
                        tabIndex={0}
                        aria-label={step.fullLabel}
                        onMouseEnter={() => setActiveStepIndex(idx)}
                        onClick={() => setActiveStepIndex(idx)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setActiveStepIndex(idx);
                          } else if (event.key === 'ArrowRight') {
                            event.preventDefault();
                            setActiveStepIndex(Math.min(steps.length - 1, idx + 1));
                          } else if (event.key === 'ArrowLeft') {
                            event.preventDefault();
                            setActiveStepIndex(Math.max(0, idx - 1));
                          }
                        }}
                      />
                    );
                  })}
                </svg>
              </div>

              {/* Multi-Model Side-by-Side Step Inspector */}
              {activeStep && safeActiveIndex >= 0 && (
                <div className="step-inspector" aria-live="polite">
                  <div className="step-inspector-head">
                    <div>
                      <strong>{activeStep.fullLabel}</strong>
                      <span>
                        {language === 'ar' ? 'المتوسط:' : 'Mean:'}{' '}
                        <b>{formatMetricValue(stepStats[safeActiveIndex].metricMean)}</b>
                        {' · '}
                        {language === 'ar' ? 'الفارق:' : 'Spread:'}{' '}
                        <b>{formatSpread(stepStats[safeActiveIndex].metricSpread)}</b>
                      </span>
                    </div>
                    {stepStats[safeActiveIndex].stepAgreement !== null && (
                      <span className={`agree-badge tier-${agreementTier(stepStats[safeActiveIndex].stepAgreement)}`}>
                        {language === 'ar' ? 'توافق هذا الوقت:' : 'Agreement:'}{' '}
                        {stepStats[safeActiveIndex].stepAgreement}{pctSign}
                      </span>
                    )}
                  </div>

                  <div className="step-inspector-models">
                    {[...activeModels]
                      .sort((a, b) => {
                        const va = getMetricDisplayValue(activeStep.models[a.key], metric, 'primary');
                        const vb = getMetricDisplayValue(activeStep.models[b.key], metric, 'primary');
                        if (va === null && vb === null) return 0;
                        if (va === null) return 1;
                        if (vb === null) return -1;
                        return vb - va;
                      })
                      .map((model) => {
                        const reading = activeStep.models[model.key];
                        const primaryVal = getMetricDisplayValue(reading, metric, 'primary');
                        const outOfRange = !isModelActiveInStep(reading);
                        return (
                          <div
                            key={`insp-${model.key}`}
                            className={`inspector-chip ${outOfRange ? 'out-of-range' : ''} ${highlightedModel === model.key ? 'focused' : ''}`}
                            onMouseEnter={() => setHighlightedModel(model.key)}
                            onMouseLeave={() => setHighlightedModel(null)}
                          >
                            <i style={{ background: model.color }} />
                            <CountryFlag countryCode={model.countryCode} label={model.label} />
                            <b>{model.label}</b>
                            {reading.weatherCode !== null && (
                              <span className="inspector-wx" title={getWeatherDescription(reading.weatherCode, language)}>
                                <WeatherIcon code={reading.weatherCode} isDay={!activeStep.isNight} />
                              </span>
                            )}
                            <strong>
                              {outOfRange
                                ? (language === 'ar' ? 'خارج المدى' : 'Out of range')
                                : metric === 'temperature' && granularity === 'daily' && reading.tempHigh !== null && reading.tempLow !== null
                                  ? `${Math.round(convertTemp(reading.tempHigh, temperatureUnit))}° / ${Math.round(convertTemp(reading.tempLow, temperatureUnit))}°`
                                  : formatMetricValue(primaryVal)}
                            </strong>
                            {!outOfRange && metric === 'wind' && reading.gusts !== null && (
                              <small>{language === 'ar' ? 'هبات' : 'Gusts'} {Math.round(convertWind(reading.gusts, windUnit))}</small>
                            )}
                            {!outOfRange && metric === 'precipitation' && reading.precipProb !== null && (
                              <small>{Math.round(reading.precipProb)}{pctSign}</small>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="graph-empty">
              {language === 'ar'
                ? 'لا توجد فترة زمنية مشتركة بين النماذج المختارة'
                : 'No common forecast period is available for the selected models'}
            </div>
          )}
        </section>
      )}

      {/* Professional Windy-Style Multi-Model Comparison Table */}
      {workspaceMode === 'compare' && (displayMode === 'both' || displayMode === 'table') && steps.length > 0 && (
        <section className="model-table-section" aria-label={language === 'ar' ? 'جدول مقارنة النماذج الرقمي' : 'Numerical weather model comparison table'}>
          <header className="table-section-head">
            <div>
              <strong>
                {language === 'ar' ? 'جدول مقارنة النماذج التفصيلي' : 'Detailed Multi-Model Comparison Table'}
              </strong>
              <span>
                {language === 'ar'
                  ? 'اضغط على أي عمود لمزامنته مع الرسم البياني · يمكنك تفعيل نموذج أو عدة نماذج مباشرة أو العودة لجميع النماذج من هنا'
                  : 'Click any column to sync with the chart · Toggle one or multiple models directly here, or restore all models in one click'}
              </span>
            </div>

            <div className="table-site-source-bar" role="group" aria-label={t.forecastSource}>
              <div className="table-site-status">
                <small>{t.forecastSource}:</small>
                <span className="participant-flags">
                  {siteActiveKeys.map((key) => {
                    const m = weatherModels.find((item) => item.key === key);
                    return m ? <CountryFlag key={`tbl-src-${key}`} countryCode={m.countryCode} label={m.label} /> : null;
                  })}
                </span>
                <b>{siteSourceLabel}</b>
              </div>
              <div className="table-site-actions">
                <button
                  type="button"
                  className={`table-source-btn ${isAllSiteModelsActive ? 'active' : ''}`}
                  onClick={() => applyModelsToSite(MODEL_KEYS)}
                >
                  {isAllSiteModelsActive && <FiCheck />}
                  {language === 'ar' ? 'تفعيل الكل' : 'Use all'}
                </button>
                {activeSelection.length < MODEL_KEYS.length && (
                  <button
                    type="button"
                    className={`table-source-btn ${isComparisonSelectionApplied ? 'active' : ''}`}
                    onClick={() => applyModelsToSite(activeSelection)}
                  >
                    {isComparisonSelectionApplied && <FiCheck />}
                    {language === 'ar' ? `اعتماد المختارة (${activeSelection.length})` : `Use selected (${activeSelection.length})`}
                  </button>
                )}
              </div>
            </div>
          </header>

          <div className="model-table-scroll" ref={tableScrollRef}>
            <table className="model-compare-table">
              <thead>
                <tr>
                  <th scope="col" className="sticky-model-col">
                    <div className="sticky-head-inner">
                      <span>{language === 'ar' ? 'النموذج' : 'Model'}</span>
                      <small>{activeMetricMeta.unit}</small>
                    </div>
                  </th>
                  {steps.map((step, idx) => {
                    const isActiveCol = idx === safeActiveIndex;
                    const tier = agreementTier(stepStats[idx].stepAgreement);
                    return (
                      <th
                        key={`th-${step.id}`}
                        scope="col"
                        data-step-col={idx}
                        className={`step-col-head ${isActiveCol ? 'active-col' : ''} ${step.isNight ? 'night-col' : ''}`}
                        onClick={() => setActiveStepIndex(idx)}
                      >
                        <button type="button" className="col-select-btn" onClick={() => setActiveStepIndex(idx)}>
                          <strong>{step.shortLabel}</strong>
                          <span>{step.subLabel || (granularity !== 'daily' ? '' : '')}</span>
                          {stepStats[idx].stepAgreement !== null && (
                            <i className={`col-tier-dot tier-${tier}`} />
                          )}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody>
                {activeModels.map((model) => {
                  const runCode = formatRunCycleCode(modelRunTimes?.[model.key]);
                  const runTitle = formatRunTooltip(modelRunTimes?.[model.key], timezone, language);
                  const isRowSelectedForSite = !isAllSiteModelsActive && siteActiveKeys.includes(model.key);
                  return (
                    <tr
                      key={`row-${model.key}`}
                      className={highlightedModel === model.key ? 'row-highlighted' : ''}
                      onMouseEnter={() => setHighlightedModel(model.key)}
                      onMouseLeave={() => setHighlightedModel(null)}
                    >
                      <th scope="row" className="sticky-model-col">
                        <div className="table-model-cell" title={runTitle}>
                          <span className="row-color-bar" style={{ background: model.color }} />
                          <CountryFlag countryCode={model.countryCode} label={model.label} />
                          <div className="table-model-info">
                            <b>{model.label}</b>
                            <small>{language === 'ar' ? model.nameAr : model.nameEn}</small>
                            {runCode && (
                              <em>
                                {language === 'ar' ? <>دورة <bdi dir="ltr">{runCode}</bdi></> : <><bdi dir="ltr">{runCode}</bdi> run</>}
                              </em>
                            )}
                          </div>
                          <button
                            type="button"
                            className={`row-use-btn ${isRowSelectedForSite ? 'active' : ''}`}
                            aria-pressed={isRowSelectedForSite}
                            onClick={() => toggleSiteModelFromTable(model.key)}
                            title={
                              isRowSelectedForSite
                                ? (language === 'ar'
                                    ? 'إلغاء تفعيل هذا النموذج (عند إلغاء آخر نموذج يتم الرجوع لجميع النماذج)'
                                    : 'Deactivate this model (removing the last model restores all models)')
                                : isAllSiteModelsActive
                                  ? (language === 'ar'
                                      ? 'تفعيل هذا النموذج على الموقع (ويمكنك بعدها إضافة نماذج أخرى بالنقر عليها)'
                                      : 'Activate this model on the site (then click others to combine)')
                                  : (language === 'ar'
                                      ? 'إضافة هذا النموذج إلى التجميع المفعّل على الموقع'
                                      : 'Add this model to the active site blend')
                            }
                            aria-label={`${isRowSelectedForSite ? (language === 'ar' ? 'إلغاء تفعيل' : 'Remove') : (language === 'ar' ? 'تفعيل' : 'Use')} ${model.label}`}
                          >
                            {isRowSelectedForSite ? (
                              <>
                                <FiCheck />
                                <span>{language === 'ar' ? 'مفعّل' : 'On'}</span>
                              </>
                            ) : (
                              language === 'ar' ? 'تفعيل' : 'Use'
                            )}
                          </button>
                        </div>
                      </th>

                      {steps.map((step, idx) => {
                        const reading = step.models[model.key];
                        const outOfRange = !isModelActiveInStep(reading);
                        const isActiveCol = idx === safeActiveIndex;
                        const primaryVal = getMetricDisplayValue(reading, metric, 'primary');
                        const outlier = !outOfRange && isOutlierValue(primaryVal, stepStats[idx].metricMean);

                        if (outOfRange) {
                          return (
                            <td
                              key={`cell-${model.key}-${step.id}`}
                              className={`cell-empty ${isActiveCol ? 'active-col' : ''}`}
                              title={t.modelUnavailable}
                              onClick={() => setActiveStepIndex(idx)}
                            >
                              <span>—</span>
                            </td>
                          );
                        }

                        const bgTint = metric === 'temperature'
                          ? tempTint(reading.tempHigh)
                          : metric === 'precipitation'
                            ? precipTint(reading.precip)
                            : metric === 'wind'
                              ? windTint(reading.wind)
                              : metric === 'pressure'
                                ? pressureTint(reading.pressure)
                                : undefined;

                        return (
                          <td
                            key={`cell-${model.key}-${step.id}`}
                            className={`model-data-cell ${isActiveCol ? 'active-col' : ''} ${outlier ? 'cell-outlier' : ''}`}
                            style={bgTint ? { background: bgTint } : undefined}
                            onClick={() => setActiveStepIndex(idx)}
                          >
                            {metric === 'temperature' && (
                              <div className="cell-rich">
                                {reading.weatherCode !== null && (
                                  <span className="cell-icon" title={getWeatherDescription(reading.weatherCode, language)}>
                                    <WeatherIcon code={reading.weatherCode} isDay={!step.isNight} />
                                  </span>
                                )}
                                <strong className="cell-temp-main">
                                  {reading.tempHigh !== null ? `${Math.round(convertTemp(reading.tempHigh, temperatureUnit))}°` : '—'}
                                  {granularity === 'daily' && reading.tempLow !== null && (
                                    <em>{Math.round(convertTemp(reading.tempLow, temperatureUnit))}°</em>
                                  )}
                                </strong>
                                <div className="cell-sub-row">
                                  {reading.precip !== null && reading.precip >= 0.1 && (
                                    <span className="cell-rain-tag">
                                      {reading.precip >= 10 ? reading.precip.toFixed(0) : reading.precip.toFixed(1)}
                                    </span>
                                  )}
                                  {reading.wind !== null && (
                                    <span className="cell-wind-tag">
                                      {reading.windDir !== null && (
                                        <i
                                          className="wind-arrow"
                                          style={{ transform: `rotate(${Math.round((reading.windDir + 180) % 360)}deg)` }}
                                          aria-hidden="true"
                                        >
                                          ↑
                                        </i>
                                      )}
                                      {Math.round(convertWind(reading.wind, windUnit))}
                                    </span>
                                  )}
                                </div>
                              </div>
                            )}

                            {metric === 'precipitation' && (
                              <div className="cell-rich">
                                <strong>{reading.precip !== null ? `${reading.precip >= 10 ? reading.precip.toFixed(0) : reading.precip.toFixed(1)}` : '—'}</strong>
                                <small>{mmLabel}</small>
                                {reading.snow !== null && reading.snow >= 0.1 && (
                                  <span className="cell-snow-tag">❄ {reading.snow.toFixed(1)} {cmLabel}</span>
                                )}
                                {reading.precipProb !== null && (
                                  <span className="cell-prob-tag">{Math.round(reading.precipProb)}{pctSign}</span>
                                )}
                              </div>
                            )}

                            {metric === 'wind' && (
                              <div className="cell-rich">
                                <div className="cell-wind-big">
                                  {reading.windDir !== null && (
                                    <i
                                      className="wind-arrow"
                                      style={{ transform: `rotate(${Math.round((reading.windDir + 180) % 360)}deg)` }}
                                      title={`${Math.round(reading.windDir)}°`}
                                    >
                                      ↑
                                    </i>
                                  )}
                                  <strong>{reading.wind !== null ? Math.round(convertWind(reading.wind, windUnit)) : '—'}</strong>
                                </div>
                                {reading.windDir !== null && <small>{windCompass(reading.windDir, language)}</small>}
                                {reading.gusts !== null && (
                                  <span className="cell-gust-tag">
                                    {language === 'ar' ? 'هـ' : 'G'} {Math.round(convertWind(reading.gusts, windUnit))}
                                  </span>
                                )}
                              </div>
                            )}

                            {metric === 'clouds' && (
                              <div className="cell-rich">
                                <strong>{reading.clouds !== null ? `${Math.round(reading.clouds)}${pctSign}` : '—'}</strong>
                                {reading.clouds !== null && (
                                  <div className="cloud-mini-bar">
                                    <i style={{ width: `${Math.max(0, Math.min(100, Math.round(reading.clouds)))}%` }} />
                                  </div>
                                )}
                              </div>
                            )}

                            {metric === 'pressure' && (
                              <div className="cell-rich">
                                <strong>{reading.pressure !== null ? Math.round(reading.pressure) : '—'}</strong>
                                <small>{hpaShort}</small>
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}

                {/* Optional Secondary External Reference Providers (Visual Crossing / WeatherAPI) in Daily Mode */}
                {externalDailyRows.map((ext) => (
                  <tr key={`ext-${ext.id}`} className="external-ref-row">
                    <th scope="row" className="sticky-model-col">
                      <div className="table-model-cell">
                        <span className="row-color-bar" style={{ background: ext.color }} />
                        <div className="table-model-info">
                          <b>{ext.label}</b>
                          <small>{language === 'ar' ? 'مصدر مرجعي ثانوي' : 'Secondary provider'}</small>
                        </div>
                      </div>
                    </th>
                    {steps.map((step, idx) => {
                      const extDay = ext.byDate.get(step.date);
                      const isActiveCol = idx === safeActiveIndex;
                      if (!extDay || (metric !== 'temperature' && metric !== 'precipitation')) {
                        return (
                          <td key={`ext-${ext.id}-${step.id}`} className={`cell-empty ${isActiveCol ? 'active-col' : ''}`}>
                            <span>—</span>
                          </td>
                        );
                      }
                      return (
                        <td
                          key={`ext-${ext.id}-${step.id}`}
                          className={`model-data-cell ${isActiveCol ? 'active-col' : ''}`}
                          onClick={() => setActiveStepIndex(idx)}
                        >
                          {metric === 'temperature' ? (
                            <div className="cell-rich">
                              <strong className="cell-temp-main">
                                {Math.round(convertTemp(extDay.temperature_2m_max, temperatureUnit))}°
                                <em>{Math.round(convertTemp(extDay.temperature_2m_min, temperatureUnit))}°</em>
                              </strong>
                            </div>
                          ) : (
                            <div className="cell-rich">
                              <strong>{extDay.precipitation_sum.toFixed(1)}</strong>
                              <small>{mmLabel}</small>
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>

              <tfoot>
                <tr className="summary-mean-row">
                  <th scope="row" className="sticky-model-col">
                    <div className="table-summary-label">
                      <FiCompass />
                      <div>
                        <b>{language === 'ar' ? 'المتوسط (الإجماع)' : 'Consensus Mean'}</b>
                        <small>{language === 'ar' ? 'النماذج المشاركة' : 'Participating'}</small>
                      </div>
                      <button
                        type="button"
                        className={`row-use-btn ${isAllSiteModelsActive ? 'active' : ''}`}
                        onClick={() => applyModelsToSite(MODEL_KEYS)}
                        title={language === 'ar' ? 'الرجوع إلى تجميع جميع النماذج على الموقع' : 'Restore all models blend on the site'}
                      >
                        {isAllSiteModelsActive ? (
                          <>
                            <FiCheck />
                            <span>{language === 'ar' ? 'الكل' : 'All'}</span>
                          </>
                        ) : (
                          language === 'ar' ? 'الكل' : 'All'
                        )}
                      </button>
                    </div>
                  </th>
                  {stepStats.map((stat, idx) => (
                    <td
                      key={`mean-${steps[idx].id}`}
                      className={idx === safeActiveIndex ? 'active-col' : ''}
                      onClick={() => setActiveStepIndex(idx)}
                    >
                      <strong>{formatMetricValue(stat.metricMean)}</strong>
                      <small>{stat.participantCount}/{activeSelection.length}</small>
                    </td>
                  ))}
                </tr>

                <tr className="summary-spread-row">
                  <th scope="row" className="sticky-model-col">
                    <div className="table-summary-label">
                      <FiActivity />
                      <div>
                        <b>{language === 'ar' ? 'التشتت والتوافق' : 'Spread & Agreement'}</b>
                        <small>{language === 'ar' ? 'الفارق بين الأعلى والأدنى' : 'Max − Min range'}</small>
                      </div>
                    </div>
                  </th>
                  {stepStats.map((stat, idx) => {
                    const tier = agreementTier(stat.stepAgreement);
                    return (
                      <td
                        key={`spread-${steps[idx].id}`}
                        className={idx === safeActiveIndex ? 'active-col' : ''}
                        onClick={() => setActiveStepIndex(idx)}
                      >
                        <span className="spread-val">{formatSpread(stat.metricSpread)}</span>
                        {stat.stepAgreement !== null ? (
                          <em className={`mini-tier-pill tier-${tier}`}>
                            {stat.stepAgreement}{pctSign}
                          </em>
                        ) : (
                          <em className="mini-tier-pill tier-single">
                            {language === 'ar' ? 'منفرد' : '1'}
                          </em>
                        )}
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      {/* Custom Blend Daily Forecast Cards (zero empty out-of-range cards!) */}
      {workspaceMode === 'blend' && (
        <div className="selected-model-forecast">
          <header>
            <span className="participant-flags">
              {customBlendModels.map((key) => {
                const model = weatherModels.find((item) => item.key === key)!;
                return <CountryFlag key={`blend-head-${key}`} countryCode={model.countryCode} label={model.label} />;
              })}
            </span>
            <div>
              <strong>{t.customBlend}</strong>
              <span>
                {t.participatingModels} · {formatDaysCount(steps.length, language)}
              </span>
            </div>
          </header>
          <div className="model-days">
            {steps.map((step, idx) => {
              const participants = customBlendModels.filter((key) => isModelActiveInStep(step.models[key]));
              const maximum = average(participants.map((key) => step.models[key].tempHigh));
              const minimum = average(participants.map((key) => step.models[key].tempLow));
              const rain = average(participants.map((key) => step.models[key].precip));
              const windMax = average(participants.map((key) => step.models[key].wind));
              const spread = stepStats[idx]?.tempSpreadC;
              return (
                <article key={`custom-${step.id}`}>
                  <div className="blend-card-head">
                    <span>{step.shortLabel}</span>
                    <small>{step.subLabel}</small>
                  </div>
                  <span className="participant-flags">
                    {participants.map((key) => {
                      const model = weatherModels.find((item) => item.key === key)!;
                      return <CountryFlag key={`${step.id}-${key}`} countryCode={model.countryCode} label={model.label} />;
                    })}
                  </span>
                  <strong>
                    {maximum === null || minimum === null
                      ? '—'
                      : `${Math.round(convertTemp(maximum, temperatureUnit))}° / ${Math.round(convertTemp(minimum, temperatureUnit))}°`}
                  </strong>
                  <div className="blend-card-metrics">
                    <small>{rain === null ? '—' : `${rain.toFixed(1)} ${mmLabel}`}</small>
                    {windMax !== null && <small>{Math.round(convertWind(windMax, windUnit))} {windLabel}</small>}
                  </div>
                  {spread !== null && (
                    <em className="blend-spread-note">
                      ±{convertTempDelta(spread / 2, temperatureUnit).toFixed(1)}°
                    </em>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
