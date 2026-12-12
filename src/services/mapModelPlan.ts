/**
 * Decides what the map draws for a field, a forecast step and the selected model button,
 * and which one-line notice explains it. Rules (agreed with the site owner, 1 Dec 2026):
 *  - A model button drives the map fields it can provide (Open-Meteo grid of that model).
 *  - ICON = DWD's own ICON tiles (higher detail than the grid).
 *  - When the selected model doesn't provide a field or a step, the best alternative is
 *    drawn automatically and the source card says so in one tidy line.
 *  - The source card always names the source actually drawn.
 */
import type { ForecastSource, WeatherMapField } from '../types';
import {
  ColourStop,
  GRID_MODELS,
  GridModelKey,
  GridVariable,
  gridHasField,
  gridIndexForHour,
  parseColour,
  RegionalGrid,
  rainWindow
} from './regionalGrid';
import {
  cloudLegend,
  humidityLegend,
  LegendBand,
  MapLegend,
  precipitationLegend,
  temperatureLegend
} from './weatherTileService';

export interface Notice { ar: string; en: string }

export type GridField = 'temperature' | 'precipitation' | 'clouds' | 'wind' | 'humidity' | 'pressure' | 'cape';

export type GridState = Partial<Record<GridModelKey, RegionalGrid | 'error'>>;

export type FieldPlan =
  | { type: 'dwd'; variant: 'default' | 'icon'; notice?: Notice }
  | { type: 'observed'; notice?: Notice }
  | { type: 'grid'; model: GridModelKey; grid: RegionalGrid; t: number; notice?: Notice }
  | { type: 'loading'; model: GridModelKey; notice?: Notice }
  | { type: 'unavailable'; notice: Notice };

const variableOf: Record<GridField, GridVariable> = {
  temperature: 'temperature_2m',
  precipitation: 'precipitation',
  clouds: 'cloud_cover',
  wind: 'wind_speed_10m',
  humidity: 'relative_humidity_2m',
  pressure: 'pressure_msl',
  cape: 'cape'
};

const fieldName: Record<GridField, Notice> = {
  temperature: { ar: 'الحرارة', en: 'temperature' },
  precipitation: { ar: 'الهطول', en: 'precipitation' },
  clouds: { ar: 'توقع الغيوم', en: 'cloud forecast' },
  wind: { ar: 'الرياح', en: 'wind' },
  humidity: { ar: 'الرطوبة', en: 'humidity' },
  pressure: { ar: 'الضغط', en: 'pressure' },
  cape: { ar: 'احتمال العواصف الرعدية', en: 'thunderstorm potential' }
};

export const modelName = (model: GridModelKey, language: 'ar' | 'en') =>
  language === 'ar' ? `النموذج ${GRID_MODELS[model].ar}` : `the ${GRID_MODELS[model].en} model`;

const isModel = (source: ForecastSource): source is GridModelKey =>
  source === 'ecmwf' || source === 'gfs' || source === 'icon' || source === 'gem' || source === 'jma';

/** True when the grid of a model has this field at this step (rain: the whole 6-hour window). */
export function gridProvides(grid: RegionalGrid, field: GridField, forecastHour: number) {
  if (field === 'precipitation') {
    const window = rainWindow(grid, forecastHour);
    return !!window && window.complete;
  }
  const t = gridIndexForHour(grid, forecastHour);
  if (field === 'wind') return gridHasField(grid, 'wind_speed_10m', t) && gridHasField(grid, 'wind_direction_10m', t);
  if (field === 'cape') {
    // CAPE = 0 everywhere is how a model without CAPE can also look; require some signal or a real series.
    return gridHasField(grid, 'cape', t);
  }
  return gridHasField(grid, variableOf[field], t);
}

/** DWD can draw these four fields itself (tiles), so they never need a grid fallback. */
const dwdCapable = (field: GridField) =>
  field === 'temperature' || field === 'precipitation' || field === 'wind' || field === 'humidity';

/**
 * Fields DWD draws first for blend/ICON. Humidity is not one of them: DWD's map is at 1000 hPa,
 * which is below ground over the plateaus (Saudi/Iran/Jordan) and its slow tiles left blend
 * "Now" blank (1 Dec 2026). The grids give 2 m humidity everywhere; DWD stays a last fallback.
 */
const dwdFirst = (field: GridField) => dwdCapable(field) && field !== 'humidity';

/**
 * Plan for one map field. `grids` holds the grids loaded so far; when a needed grid is
 * missing the plan is `loading` with the model to load.
 */
export function planField(field: GridField, forecastHour: number, source: ForecastSource, grids: GridState): FieldPlan {
  const selected = isModel(source) ? source : null;
  const blendNotice = (drawn: Notice): Notice => ({
    ar: `التجميع يخص توقع الموقع فقط؛ ${fieldName[field].ar} على الخريطة من ${drawn.ar}`,
    en: `The blend is for the location forecast; the map's ${fieldName[field].en} comes from ${drawn.en}`
  });

  // Blend / custom blend: the map has no "blended" layer.
  if (!selected) {
    if (dwdFirst(field)) {
      return { type: 'dwd', variant: 'default', notice: blendNotice({ ar: 'الأرصاد الألمانية (الأدق على الخريطة)', en: 'DWD (the most detailed map)' }) };
    }
    return planGrid(field, forecastHour, 'ecmwf', grids, blendNotice({ ar: 'النموذج الأوروبي ECMWF', en: 'the European ECMWF model' }));
  }

  // ICON: DWD's own ICON tiles where DWD has them.
  if (selected === 'icon' && dwdFirst(field)) return { type: 'dwd', variant: 'icon' };

  return planGrid(field, forecastHour, selected, grids);
}

function planGrid(field: GridField, forecastHour: number, model: GridModelKey, grids: GridState, notice?: Notice): FieldPlan {
  const state = grids[model];
  const fallbackNotice = (to: Notice, reason: 'field' | 'load'): Notice => reason === 'load'
    ? {
      ar: `تعذّر تحميل ${modelName(model, 'ar')} الآن، فعرضنا ${to.ar} بدلًا منه`,
      en: `Couldn't load ${modelName(model, 'en')} right now — showing ${to.en} instead`
    }
    : {
      ar: `${modelName(model, 'ar')} لا يوفّر ${fieldName[field].ar} على الخريطة لهذا الوقت، فعرضنا ${to.ar} بدلًا منه`,
      en: `${capitalise(modelName(model, 'en'))} doesn't provide ${fieldName[field].en} on the map for this time — showing ${to.en} instead`
    };
  if (state === undefined) return { type: 'loading', model, notice };
  const provides = state !== 'error' && gridProvides(state, field, forecastHour);
  if (state !== 'error' && provides) {
    return { type: 'grid', model, grid: state, t: gridIndexForHour(state, forecastHour), notice };
  }
  const reason = state === 'error' ? 'load' : 'field';
  // 1st alternative: ECMWF grid (best match with the satellite in our check).
  if (model !== 'ecmwf') {
    const ecmwf = grids.ecmwf;
    const ecmwfNotice = fallbackNotice({ ar: 'النموذج الأوروبي ECMWF', en: 'the European ECMWF model' }, reason);
    if (ecmwf === undefined) return { type: 'loading', model: 'ecmwf', notice: ecmwfNotice };
    if (ecmwf !== 'error' && gridProvides(ecmwf, field, forecastHour)) {
      return { type: 'grid', model: 'ecmwf', grid: ecmwf, t: gridIndexForHour(ecmwf, forecastHour), notice: ecmwfNotice };
    }
  }
  // 2nd alternative: DWD tiles (temperature, rain, wind, humidity, and AICON isobars for pressure).
  if (dwdCapable(field) || field === 'pressure') {
    return { type: 'dwd', variant: 'default', notice: fallbackNotice({ ar: 'الأرصاد الألمانية', en: 'DWD' }, reason) };
  }
  return {
    type: 'unavailable',
    notice: {
      ar: `${fieldName[field].ar}: تعذّر تحميل بيانات التوقع الآن، حاول بعد قليل`,
      en: `${capitalise(fieldName[field].en)}: forecast data unavailable right now, try again shortly`
    }
  };
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Notice for fields/overlays that have one source only and don't follow the model buttons. */
export function singleSourceNotice(
  kind:
    | 'uv'
    | 'dust'
    | 'dustGlobal'
    | 'aerosolGlobal'
    | 'fogObserved'
    | 'fogForecast'
    | 'satellite'
    | 'polarSatellite'
    | 'radar'
    | 'cloudsNow'
    | 'lightningNow',
  source: ForecastSource
): Notice | undefined {
  const selected = isModel(source);
  if (kind === 'uv') return { ar: 'مؤشر الأشعة الساعي يتغير حسب زاوية الشمس والغيوم (صفر ليلًا)', en: 'Hourly UV adjusts by solar elevation and cloud cover (0 at night)' };
  if (kind === 'dustGlobal') return { ar: 'توقع الغبار الصحراوي العالمي من NOAA GEFS-Aerosols (دقة 0.25°)', en: 'Global mineral dust forecast from NOAA GEFS-Aerosols (0.25°)' };
  if (kind === 'aerosolGlobal') return { ar: 'توقع إجمالي الهباء الجوي (غبار ودخان وملوثات) من NOAA GEFS-Aerosols (دقة 0.25°)', en: 'Global total aerosol forecast (dust, smoke, haze) from NOAA GEFS-Aerosols (0.25°)' };
  if (kind === 'dust') return { ar: 'رصد حيّ للغبار من القمر الصناعي Meteosat-12 (لا يتغير مع زر النموذج)', en: 'Live satellite dust observation from Meteosat-12 (independent of model)' };
  if (kind === 'fogObserved') return { ar: 'رصد حيّ للضباب والسحب المنخفضة من القمر الصناعي Meteosat-12', en: 'Live satellite fog and low cloud observation from Meteosat-12' };
  if (kind === 'fogForecast') return { ar: 'توقع الضباب ومدى الرؤية السطحية من NOAA GFS (دقة 0.25°)', en: 'Surface visibility and fog forecast from NOAA GFS (0.25°)' };
  if (kind === 'satellite') return { ar: 'صور حقيقية من الأقمار الصناعية الثابتة (حركة آخر ساعتين)', en: 'Real geostationary satellite imagery (2-hour loop)' };
  if (kind === 'polarSatellite') return { ar: 'صور يومية من القمر القطبي (ناسا VIIRS)، وتغطي القطبين والعالم', en: 'Daily polar-orbiting imagery (NASA VIIRS) covering both poles and the globe' };
  if (kind === 'radar') return { ar: 'رصد حيّ من الرادار + توقع قصير المدى (+10…+60 د)؛ المناطق الداكنة خارج تغطية الرادار', en: 'Live radar + short-term advection nowcast (+10…+60 min); dark regions are outside radar coverage' };
  if (!selected) return undefined;
  if (kind === 'cloudsNow') return { ar: '«الآن» غيوم حقيقية من القمر الصناعي؛ توقع النموذج المختار يبدأ من +3 ساعات', en: '"Now" shows real satellite clouds; the selected model starts at +3 h' };
  return { ar: '«الآن» بروق مرصودة فعلًا؛ توقع العواصف (CAPE) يبدأ من +3 ساعات', en: '"Now" shows observed lightning; CAPE thunderstorm forecast starts at +3 h' };
}

// ---------------------------------------------------------------- colours & legends

/** Discrete colour stops built from a legend's bands (first band = below the first threshold). */
function stopsFromBands(bands: LegendBand[], thresholds: number[], transparentFirst = false): ColourStop[] {
  const stops: ColourStop[] = [{ value: -1e9, color: transparentFirst ? [0, 0, 0, 0] : parseColour(bands[0].color) }];
  thresholds.forEach((value, k) => stops.push({ value, color: parseColour(bands[k + 1].color) }));
  return stops;
}

export const temperatureStops = stopsFromBands(
  temperatureLegend.bands ?? [],
  [-60, -55, -50, -45, -40, -35, -30, -25, -20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35, 40]
);
export const precipitationStops = stopsFromBands(
  precipitationLegend.bands ?? [],
  [0.1, 0.3, 0.7, 1.5, 3.5, 7, 12, 18, 25, 35, 50, 70, 90, 125, 200, 300],
  true
);
export const humidityStops = stopsFromBands(
  humidityLegend.bands ?? [],
  [15, 30, 45, 60, 70, 80, 90, 95],
  true
);

const windColours = ['#B8E3FF', '#7CC6F2', '#39A8D9', '#2BB673', '#F2D13A', '#F29A2E', '#E8552B', '#C7182F', '#8E1B6E'];
const windThresholds = [5, 10, 15, 20, 25, 30, 40, 50];
export const windBands: LegendBand[] = windColours.map((color, k) => ({
  color,
  label: k === 0 ? '< 5' : k === windColours.length - 1 ? '> 50' : `${windThresholds[k - 1]} – ${windThresholds[k]}`
}));
// Calm (< 5 kn) is drawn faint, so a quiet day does not wash the whole map blue and the
// land, sea and borders stay readable (seen 1 Dec 2026 at 1920 px).
export const windStops = stopsFromBands(windBands, windThresholds)
  .map((stop, k) => (k === 0 ? { ...stop, color: [stop.color[0], stop.color[1], stop.color[2], 90] as [number, number, number, number] } : stop));
/** MapLibre `step` expression stops for the arrow colours (same colours as the legend). */
export const windColourExpression = ['step', ['get', 'kn'], windColours[0], ...windThresholds.flatMap((value, k) => [value, windColours[k + 1]])];

export const gridWindLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'عقدة (العقدة ≈ 1.85 كم/س)',
  unitEn: 'knots (1 kn ≈ 1.85 km/h)',
  bands: windBands,
  noteAr: 'يشير السهم إلى جهة حركة الريح، واللون = السرعة',
  noteEn: 'Arrows point where the wind blows; colour = speed'
};

export const gridLegends: Record<Exclude<GridField, 'cape' | 'pressure'>, MapLegend> = {
  temperature: temperatureLegend,
  precipitation: precipitationLegend,
  clouds: cloudLegend,
  wind: gridWindLegend,
  humidity: humidityLegend
};

/** Source-card label for a grid field. */
export function gridSourceLabel(field: GridField, model: GridModelKey, language: 'ar' | 'en') {
  const what: Record<GridField, Notice> = {
    temperature: { ar: 'حرارة على ارتفاع 2 م', en: '2 m temperature' },
    precipitation: { ar: 'مجموع المطر كل 6 ساعات', en: '6-hour rain total' },
    clouds: { ar: 'توقع غطاء الغيوم', en: 'cloud-cover forecast' },
    wind: { ar: 'رياح على ارتفاع 10 م', en: '10 m wind' },
    humidity: { ar: 'الرطوبة النسبية على ارتفاع 2 م', en: '2 m relative humidity' },
    pressure: { ar: 'الضغط عند سطح البحر ومسارات المنخفضات', en: 'sea-level pressure and low tracks' },
    cape: { ar: 'توقع احتمال العواصف الرعدية (CAPE)', en: 'thunderstorm-potential forecast (CAPE)' }
  };
  return language === 'ar'
    ? `${what[field].ar} · ${modelName(model, 'ar')} (أوبن ميتيو)`
    : `${capitalise(what[field].en)} · ${GRID_MODELS[model].en} model (Open-Meteo)`;
}
