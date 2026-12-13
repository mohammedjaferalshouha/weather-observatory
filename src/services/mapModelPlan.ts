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
export function gridProvides(grid: RegionalGrid, field: GridField, forecastHour: number, now = Date.now()) {
  if (field === 'precipitation') {
    const window = rainWindow(grid, forecastHour, now);
    return !!window && window.complete;
  }
  const t = gridIndexForHour(grid, forecastHour, now);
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
export function planField(field: GridField, forecastHour: number, source: ForecastSource, grids: GridState, now = Date.now()): FieldPlan {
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
    return planGrid(field, forecastHour, 'ecmwf', grids, blendNotice({ ar: 'النموذج الأوروبي ECMWF', en: 'the European ECMWF model' }), now);
  }

  // ICON: DWD's own ICON tiles where DWD has them.
  if (selected === 'icon' && dwdFirst(field)) return { type: 'dwd', variant: 'icon' };

  return planGrid(field, forecastHour, selected, grids, undefined, now);
}

function planGrid(field: GridField, forecastHour: number, model: GridModelKey, grids: GridState, notice?: Notice, now = Date.now()): FieldPlan {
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
  const provides = state !== 'error' && gridProvides(state, field, forecastHour, now);
  if (state !== 'error' && provides) {
    return { type: 'grid', model, grid: state, t: gridIndexForHour(state, forecastHour, now), notice };
  }
  const reason = state === 'error' ? 'load' : 'field';
  // 1st alternative: ECMWF grid (best match with the satellite in our check).
  if (model !== 'ecmwf') {
    const ecmwf = grids.ecmwf;
    const ecmwfNotice = fallbackNotice({ ar: 'النموذج الأوروبي ECMWF', en: 'the European ECMWF model' }, reason);
    if (ecmwf === undefined) return { type: 'loading', model: 'ecmwf', notice: ecmwfNotice };
    if (ecmwf !== 'error' && gridProvides(ecmwf, field, forecastHour, now)) {
      return { type: 'grid', model: 'ecmwf', grid: ecmwf, t: gridIndexForHour(ecmwf, forecastHour, now), notice: ecmwfNotice };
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
  if (kind === 'dust') return { ar: 'رصد حيّ عالمي للغبار عبر الأقمار الصناعية الخمسة (لا يتغير مع زر النموذج)', en: 'Global live 5-satellite Dust RGB observation (independent of model)' };
  if (kind === 'fogObserved') return { ar: 'رصد الضباب والسحب المنخفضة عبر Meteosat-12/9 مع تكملة عالمية من تحليل NOAA GFS', en: 'Live Meteosat-12/9 Fog RGB seamlessly extended worldwide with NOAA GFS visibility analysis' };
  if (kind === 'fogForecast') return { ar: 'توقع الضباب ومدى الرؤية السطحية من NOAA GFS (دقة 0.25°)', en: 'Surface visibility and fog forecast from NOAA GFS (0.25°)' };
  if (kind === 'satellite') return { ar: 'صور حقيقية من الأقمار الصناعية الثابتة (حركة آخر ساعتين)', en: 'Real geostationary satellite imagery (2-hour loop)' };
  if (kind === 'polarSatellite') return { ar: 'دمج يومي بين قمري ناسا القطبية VIIRS NOAA-20 وNOAA-21 مع أشعة تحت حمراء لليل القطبي', en: 'Gap-free daily NASA VIIRS NOAA-20/21 polar mosaic with thermal IR for Polar Night' };
  if (kind === 'radar') return { ar: 'رصد حيّ من الرادار + توقع قصير المدى (+10…+60 د)؛ المناطق الداكنة خارج تغطية الرادار', en: 'Live radar + short-term advection nowcast (+10…+60 min); dark regions are outside radar coverage' };
  if (!selected) return undefined;
  if (kind === 'cloudsNow') return { ar: '«الآن» غيوم حقيقية من القمر الصناعي؛ توقع النموذج المختار يبدأ من +3 ساعات', en: '"Now" shows real satellite clouds; the selected model starts at +3 h' };
  return { ar: '«الآن» بروق مرصودة فعلًا؛ توقع العواصف (CAPE) يبدأ من +3 ساعات', en: '"Now" shows observed lightning; CAPE thunderstorm forecast starts at +3 h' };
}

// ---------------------------------------------------------------- colours & legends

/** Smooth continuous colour stops (matching globalFieldShader ramps, zero hard bands). */
function smoothStops(entries: Array<[number, string, number?]>): ColourStop[] {
  return entries.map(([value, hex, alpha]) => {
    const c = parseColour(hex);
    return { value, color: [c[0], c[1], c[2], alpha ?? c[3]] };
  });
}

export const temperatureStops: ColourStop[] = smoothStops([
  [-62.5, '#FFF7F3'], [-57.5, '#FDE0DD'], [-52.5, '#FCC5C0'], [-47.5, '#FA9FB5'],
  [-42.5, '#F768A1'], [-37.5, '#DD3497'], [-32.5, '#AE017E'], [-27.5, '#7A0177'],
  [-22.5, '#680099'], [-17.5, '#0570B0'], [-12.5, '#74A9CF'], [-7.5, '#BDC9E1'],
  [-2.5, '#EDF8FB'], [2.5, '#C7E9B4'], [7.5, '#FFFFB2'], [12.5, '#FED976'],
  [17.5, '#FEB24C'], [22.5, '#FD8D3C'], [27.5, '#FC4E2A'], [32.5, '#E31A1C'],
  [37.5, '#B10026'], [45.0, '#4D0000']
]);
export const precipitationStops: ColourStop[] = smoothStops([
  [0.05, '#D9F99D', 0], [0.1, '#D9F99D', 155], [0.3, '#BEF264', 235],
  [0.75, '#86EFAC'], [1.5, '#22C55E'], [3.5, '#16A34A'], [7.5, '#84CC16'],
  [12.5, '#FACC15'], [17.5, '#F59E0B'], [25.0, '#EA580C'], [35.0, '#EF4444'],
  [50.0, '#DC2626'], [70.0, '#E11D48'], [90.0, '#C026D3'], [125.0, '#9333EA'],
  [200.0, '#E9D5FF'], [300.0, '#FFFFFF']
]);
export const humidityStops: ColourStop[] = smoothStops([
  [10.0, '#FFFF4D', 0], [15.0, '#FFFF4D', 130], [22.5, '#FFFF4D'],
  [37.5, '#FFFF99'], [52.5, '#FFFFCC'], [65.0, '#FFFFE6'], [75.0, '#CBFFCC'],
  [85.0, '#66DC81'], [92.5, '#00BF00'], [97.5, '#009900'], [100.0, '#007801']
]);
export const pressureStops: ColourStop[] = smoothStops([
  [964.0, '#581C87'], [976.0, '#7C3AED'], [988.0, '#2563EB'], [996.0, '#0284C7'],
  [1004.0, '#06B6D4'], [1010.0, '#2DD4BF'], [1013.0, '#A7F3D0'], [1018.0, '#FDE047'],
  [1024.0, '#FB923C'], [1032.0, '#EF4444'], [1042.0, '#991B1B']
]);

const windColours = ['#B8E3FF', '#7CC6F2', '#39A8D9', '#2BB673', '#F2D13A', '#F29A2E', '#E8552B', '#C7182F', '#8E1B6E'];
const windThresholds = [5, 10, 15, 20, 25, 30, 40, 50];
export const windBands: LegendBand[] = windColours.map((color, k) => ({
  color,
  label: k === 0 ? '< 5' : k === windColours.length - 1 ? '> 50' : `${windThresholds[k - 1]} – ${windThresholds[k]}`
}));
export const windStops: ColourStop[] = smoothStops([
  [0.0, '#B8E3FF', 55], [4.0, '#B8E3FF', 105], [7.5, '#7CC6F2', 215],
  [12.5, '#39A8D9'], [17.5, '#2BB673'], [22.5, '#F2D13A'], [27.5, '#F29A2E'],
  [35.0, '#E8552B'], [45.0, '#C7182F'], [60.0, '#8E1B6E']
]);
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
