import { Language, WeatherMapField } from '../types';

export interface LegendBand {
  color: string;
  label: string;
}

export interface MapLegend {
  bands?: LegendBand[];
  imageUrl?: string;
  kind: 'bands' | 'image' | 'pressure' | 'wind';
  noteAr?: string;
  noteEn?: string;
  primaryLabelAr?: string;
  primaryLabelEn?: string;
  secondaryBands?: LegendBand[];
  secondaryLabelAr?: string;
  secondaryLabelEn?: string;
  unitAr?: string;
  unitEn?: string;
}

export interface WeatherRasterLayer {
  attribution: string;
  labelAr: string;
  labelEn: string;
  legend?: MapLegend;
  maxZoom: number;
  noteAr?: string;
  noteEn?: string;
  opacity: number;
  supportsForecast: boolean;
  tileSize: number;
  tileUrl: string;
  /** When set, the layer is drawn from the cached Open-Meteo regional grid instead of tiles. */
  gridVariable?: 'cloud_cover' | 'cape';
  /** When set, the field is drawn from this model's Open-Meteo grid (model buttons). */
  gridModel?: string;
  /** Clouds at "Now": drawn from the newest MTG satellite frame (observation, not forecast). */
  observedClouds?: boolean;
  /** Whole-world image (ECMWF cloud forecast): drawn as one image instead of tiles. */
  imageUrl?: string;
  imageCoordinates?: [[number, number], [number, number], [number, number], [number, number]];
  /** Valid time (ISO) of what the map actually draws for this step. */
  validTime?: string;
  /** For 6-hour totals: start of the window (ISO); validTime is its end. */
  windowStart?: string;
  /** Model run used for this step (ISO), when known. */
  runTime?: string;
  /** How the valid time should be described: hourly/3-hourly instant, 6-hour total or daily maximum. */
  timeKind?: 'instant' | 'window6h' | 'daily' | 'observation';
}

const dwdBase = 'https://maps.dwd.de/geoserver/dwd/ows';

const makeBands = (colors: string[], labels: string[]): LegendBand[] =>
  colors.map((color, index) => ({ color, label: labels[index] ?? '' }));

export const temperatureLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'درجة مئوية',
  unitEn: '°C',
  bands: makeBands(
    [
      '#FFF7F3', '#FDE0DD', '#FCC5C0', '#FA9FB5', '#F768A1', '#DD3497',
      '#AE017E', '#7A0177', '#680099', '#0570B0', '#74A9CF', '#BDC9E1',
      '#EDF8FB', '#C7E9B4', '#FFFFB2', '#FED976', '#FEB24C', '#FD8D3C',
      '#FC4E2A', '#E31A1C', '#B10026', '#4D0000'
    ],
    [
      '< −60', '−60 – −55', '−55 – −50', '−50 – −45', '−45 – −40',
      '−40 – −35', '−35 – −30', '−30 – −25', '−25 – −20', '−20 – −15',
      '−15 – −10', '−10 – −5', '−5 – 0', '0 – 5', '5 – 10', '10 – 15',
      '15 – 20', '20 – 25', '25 – 30', '30 – 35', '35 – 40', '> 40'
    ]
  )
};

export const precipitationLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'مجموع المطر بالمليمتر (6 ساعات)',
  unitEn: 'Rain total, mm (6 hours)',
  bands: makeBands(
    [
      'rgba(0, 0, 0, 0.078431375)', '#DCF7C3', '#B9F77C', '#00E601', '#00BF01', '#008017',
      '#33B9FF', '#007DFF', '#FFC040', '#E69900', '#B37700', '#FF0000',
      '#CC0000', '#A60000', '#FE00FF', '#D800D9', '#BC00BF', '#A500A6',
      '#C7B3FF', '#AA8CFF', '#8E66FF', '#FFFFFF'
    ],
    [
      '< 0.1', '0.1 – 0.5', '0.5 – 1', '1 – 2', '2 – 5', '5 – 10',
      '10 – 15', '15 – 20', '20 – 25', '25 – 30', '30 – 35', '35 – 40',
      '40 – 50', '50 – 60', '60 – 70', '70 – 80', '80 – 90', '90 – 100',
      '100 – 150', '150 – 200', '200 – 300', '> 300'
    ]
  )
};

export const humidityLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'نسبة مئوية',
  unitEn: '%',
  bands: makeBands(
    [
      'rgba(255, 255, 255, 0.01)', '#FFFF4D', '#FFFF99', '#FFFFCC', '#FFFFE6',
      '#CBFFCC', '#66DC81', '#00BF00', '#009900', '#007801'
    ],
    [
      '0 – 15', '15 – 30', '30 – 45', '45 – 60', '60 – 70',
      '70 – 80', '80 – 90', '90 – 95', '95 – 100', '> 100'
    ]
  )
};

export const cloudLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'نسبة الغطاء السحابي ٪',
  unitEn: 'Cloud cover %',
  bands: makeBands(['#C9D0DB', '#A7B1C2', '#7F8BA1', '#5A6680'], ['10 – 30', '30 – 60', '60 – 90', '> 90'])
};

export const lightningLegend: MapLegend = {
  kind: 'bands',
  primaryLabelAr: 'بروق مرصودة (آخر 5 دقائق)',
  primaryLabelEn: 'Observed lightning (last 5 min)',
  bands: makeBands(['#FFF3B0', '#FFC94A', '#FF7A1A', '#D7191C'], ['قليلة / light', 'متوسطة / moderate', 'كثيفة / dense', 'شديدة / intense']),
  secondaryLabelAr: 'احتمال العواصف الرعدية (CAPE)',
  secondaryLabelEn: 'Thunderstorm potential (CAPE)',
  secondaryBands: makeBands(['#FFF578', '#FFC828', '#FF7800', '#DC143C', '#9600A0'], ['250', '500', '1000', '2000', '3000+']),
  unitAr: 'جول/كغ',
  unitEn: 'J/kg'
};

export const radarLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'شدة الانعكاس بالديسيبل',
  unitEn: 'Reflectivity · dBZ',
  noteAr: 'الألوان مأخوذة من جدول رين فيور الرسمي للمخطط الأزرق العالمي',
  noteEn: 'Colours follow the official RainViewer Universal Blue table',
  primaryLabelAr: 'المطر',
  primaryLabelEn: 'Rain',
  bands: makeBands(
    [
      '#827B6949', '#CEC08796', '#88DDEE', '#00A3E0', '#0077AA',
      '#005588', '#FFEE00', '#FFAA00', '#FF4400', '#C10000',
      '#FFAAFF', '#FF77FF', '#FFFFFF'
    ],
    [
      '0', '10', '15', '20', '25', '30', '35',
      '40', '45', '50', '55', '60', '≥ 65'
    ]
  ),
  secondaryLabelAr: 'الثلج',
  secondaryLabelEn: 'Snow',
  secondaryBands: makeBands(
    [
      '#C7FFFF7F', '#BFFFFFFF', '#9FDFFF', '#7FBFFF', '#5F9FFF',
      '#4F8FFF', '#3F7FFF', '#2F6FFF', '#1F5FFF', '#0F4FFF',
      '#003FFF', '#002FFF', '#001FFF'
    ],
    [
      '0', '10', '15', '20', '25', '30', '35',
      '40', '45', '50', '55', '60', '≥ 65'
    ]
  )
};

import { dwdReferenceTime, forecastValidTime } from './dwdRuns';
import { mtgTileUrl } from './mtgImagery';
import { mtgDustTileUrl, satelliteTileUrl, type SatTimes } from './globalSatellite';

const dwdTiming = (layer: string, hours: number) => ({
  runTime: dwdReferenceTime(layer),
  validTime: forecastValidTime(hours, layer)
});

const dwdTile = (
  layer: string,
  style: string,
  hours: number,
  extra = ''
) =>
  `${dwdBase}?service=WMS&version=1.1.1&request=GetMap`
  + `&layers=dwd:${layer}&styles=${style}`
  + '&format=image/png&transparent=true&width=512&height=512'
  + '&interpolations=bilinear'
  + '&srs=EPSG:3857&bbox={bbox-epsg-3857}'
  + `&time=${forecastValidTime(hours, layer)}`
  + `&dim_reference_time=${dwdReferenceTime(layer)}${extra}`;

/**
 * DWD tile layer for a field. `variant: 'icon'` = the pure ICON model (when the ICON
 * button is selected); the default uses DWD's AICON for temperature, wind and pressure.
 */
export function weatherRasterForField(
  field: Exclude<WeatherMapField, 'none'>,
  forecastHour: number,
  dustImageTime?: string,
  variant: 'default' | 'icon' = 'default'
): WeatherRasterLayer {
  const commonDwd = {
    attribution: 'DWD Open Data · AICON/ICON',
    maxZoom: 10,
    opacity: 0.78,
    supportsForecast: true,
    tileSize: 512
  };

  if (field === 'temperature' && variant === 'icon') {
    return {
      ...commonDwd,
      attribution: 'DWD Open Data · ICON',
      ...dwdTiming('Icon_reg025_fd_sl_T2M', forecastHour),
      labelAr: 'الأرصاد الألمانية · نموذج ICON · حرارة على ارتفاع 2 م',
      labelEn: 'DWD · ICON model · 2 m temperature',
      legend: temperatureLegend,
      timeKind: 'instant',
      tileUrl: dwdTile('Icon_reg025_fd_sl_T2M', 'icon_reg025_fd_sl_t2m_wmc_isoarea', forecastHour)
    };
  }
  if (field === 'temperature') {
    return {
      ...commonDwd,
      ...dwdTiming('Aicon_reg025_fd_sl_T', forecastHour),
      labelAr: 'الأرصاد الألمانية · نموذج AICON · حرارة على ارتفاع 2 م',
      labelEn: 'DWD · AICON model · 2 m temperature',
      legend: temperatureLegend,
      timeKind: 'instant',
      tileUrl: dwdTile('Aicon_reg025_fd_sl_T', 'aicon_reg025_fd_sl_t2m_wmc_isoarea', forecastHour)
    };
  }
  if (field === 'precipitation') {
    return {
      ...commonDwd,
      opacity: 0.72,
      ...dwdTiming('Icon_reg025_fd_sl_TOTPREC06H', forecastHour),
      windowStart: new Date(Date.parse(forecastValidTime(forecastHour, 'Icon_reg025_fd_sl_TOTPREC06H')) - 6 * 3600000).toISOString(),
      labelAr: 'الأرصاد الألمانية · نموذج ICON · مجموع المطر كل 6 ساعات',
      labelEn: 'DWD · ICON model · 6-hour rain total',
      legend: precipitationLegend,
      timeKind: 'window6h',
      tileUrl: dwdTile(
        'Icon_reg025_fd_sl_TOTPREC06H',
        'icon_reg025_fd_sl_totprec06h_wmc_isoarea',
        forecastHour
      )
    };
  }
  if (field === 'wind') {
    const icon = variant === 'icon';
    const layer = icon ? 'Icon_reg025_fd_sl_UV10M' : 'Aicon_reg025_fd_sl_UV10M';
    return {
      ...commonDwd,
      ...(icon ? { attribution: 'DWD Open Data · ICON' } : {}),
      ...dwdTiming(layer, forecastHour),
      timeKind: 'instant',
      labelAr: `الأرصاد الألمانية · نموذج ${icon ? 'ICON' : 'AICON'} · رياح على ارتفاع 10 م`,
      labelEn: `DWD · ${icon ? 'ICON' : 'AICON'} model · 10 m wind`,
      legend: {
        kind: 'wind',
        noteAr: 'الريشة تشير لجهة حركة الريح، وكل خط طويل على الذيل = 10 عقدة، القصير = 5، والمثلث = 50 (العقدة ≈ 1.85 كم/س)',
        noteEn: 'The barb points where the wind blows; long feather = 10 kn, short = 5, flag = 50 (1 kn ≈ 1.85 km/h)',
        unitAr: 'عقدة',
        unitEn: 'kn'
      },
      noteAr: 'رياح من الأرصاد الألمانية',
      noteEn: 'Wind from DWD',
      opacity: 0.92,
      tileUrl: icon
        ? dwdTile(layer, 'icon_reg025_fd_sl_uv10m_wmc_windbarbs', forecastHour)
        : dwdTile(layer, 'aicon_reg025_fd_sl_uv10m', forecastHour)
    };
  }
  if (field === 'pressure') {
    return {
      ...commonDwd,
      ...dwdTiming('Aicon_reg025_fd_sl_PMSL', forecastHour),
      timeKind: 'instant',
      labelAr: 'الأرصاد الألمانية · نموذج AICON · الضغط عند سطح البحر',
      labelEn: 'DWD · AICON model · mean sea-level pressure',
      legend: {
        kind: 'pressure',
        noteAr: 'كل خط يصل نقاطًا لها ضغط متساو، والرقم المكتوب عليه هو الضغط عند مستوى سطح البحر',
        noteEn: 'Each isobar joins equal-pressure points; its label is mean sea-level pressure',
        unitAr: 'هكتوباسكال',
        unitEn: 'hPa'
      },
      noteAr: 'خطوط تساوي الضغط من الأرصاد الألمانية',
      noteEn: 'Isobars from DWD',
      opacity: 0.95,
      tileUrl: dwdTile('Aicon_reg025_fd_sl_PMSL', 'aicon_reg025_fd_sl_pmsl_isoline_label', forecastHour)
    };
  }
  if (field === 'humidity') {
    return {
      ...commonDwd,
      ...dwdTiming('Icon_reg025_fd_pl_RELHUM', forecastHour),
      timeKind: 'instant',
      labelAr: 'الأرصاد الألمانية · نموذج ICON · الرطوبة النسبية قرب السطح (1000 هكتوباسكال)',
      labelEn: 'DWD · ICON model · relative humidity near the surface (1000 hPa)',
      legend: humidityLegend,
      tileUrl: dwdTile(
        'Icon_reg025_fd_pl_RELHUM',
        'icon_reg025_fd_pl_relhum_wmc_isoarea_scheme',
        forecastHour,
        '&elevation=1000'
      )
    };
  }
  if (field === 'clouds') {
    if (forecastHour === 0) {
      return {
        attribution: '© EUMETSAT 2026 (Meteosat-12, Meteosat-9) · JMA (Himawari-9) · NOAA/NASA GIBS (GOES-East/West)',
        labelAr: 'رصد حقيقي · غيوم من 5 أقمار صناعية تغطي العالم · تتجدد كل 10–15 دقيقة',
        labelEn: 'Observed · clouds from 5 satellites covering the world · updates every 10–15 min',
        legend: cloudLegend,
        maxZoom: 10,
        noteAr: 'الآن = غيوم مرصودة فعلًا من الأقمار الصناعية (ليست توقعًا). اختر +6 أو أكثر لرؤية التوقع',
        noteEn: 'Now = clouds actually observed by satellite (not a forecast). Pick +6 or later for the forecast',
        observedClouds: true,
        opacity: 0.9,
        supportsForecast: true,
        tileSize: 512,
        tileUrl: '',
        timeKind: 'observation'
      };
    }
    return {
      attribution: 'Open-Meteo · ECMWF IFS',
      gridVariable: 'cloud_cover',
      labelAr: 'توقع غطاء الغيوم · نموذج ECMWF الأوروبي (أوبن ميتيو)',
      labelEn: 'Cloud-cover forecast · ECMWF model (Open-Meteo)',
      legend: cloudLegend,
      maxZoom: 10,
      noteAr: 'هذا توقع من النموذج وليس رصدًا؛ دقته حوالي 150 كم. للغيوم الحقيقية الآن اختر «الآن»',
      noteEn: 'Model forecast, not an observation; about 150 km detail. Pick "Now" for real observed clouds',
      opacity: 0.85,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'uv') {
    return {
      attribution: 'DWD · UV index',
      labelAr: 'الأرصاد الألمانية · أعلى مؤشر أشعة فوق بنفسجية باليوم',
      labelEn: 'DWD · daily maximum UV index',
      runTime: undefined,
      timeKind: 'daily',
      validTime: forecastValidTime(forecastHour, 'UVI_Global_CL'),
      legend: uvLegend,
      maxZoom: 8,
      noteAr: 'أعلى قيمة في اليوم (وقت الظهر إذا كانت السماء صافية)؛ تتغير مع اليوم لا مع الساعة',
      noteEn: 'Highest value of the day (around noon, clear sky); changes per day, not per hour',
      opacity: 0.72,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: `${dwdBase}?service=WMS&version=1.1.1&request=GetMap&layers=dwd:UVI_Global_CL&styles=`
        + '&format=image/png&transparent=true&width=512&height=512&srs=EPSG:3857&bbox={bbox-epsg-3857}'
        + `&time=${forecastValidTime(forecastHour, 'UVI_Global_CL')}`
    };
  }
  return eumetsatDustRaster(dustImageTime);
}

export const uvLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'مؤشر الأشعة فوق البنفسجية',
  unitEn: 'UV index',
  bands: makeBands(
    ['#2E7D14', '#4EB400', '#A0CE00', '#F7E400', '#F8B600', '#F88700', '#F85900', '#E82C0E', '#D8001D', '#FF0099', '#B54CFF', '#998CFF', '#D58CBC', '#EAA8D3', '#F4C8E5'],
    ['< 1', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '> 13']
  )
};

export const globalDustLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'عمق بصري للغبار (AOD 550 نانومتر)',
  unitEn: 'Dust optical depth (AOD 550 nm)',
  bands: makeBands(
    ['#F6E2B3', '#F3C876', '#E89B3C', '#D46622', '#B52F1E', '#821445', '#4A0838'],
    ['0.1', '0.2', '0.35', '0.6', '1.0', '1.8', '3.0+']
  )
};

export const globalAerosolLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'عمق بصري للهباء الجوي (AOD 550 نانومتر)',
  unitEn: 'Total aerosol optical depth (AOD 550 nm)',
  bands: makeBands(
    ['#B8DDF2', '#7EC4CF', '#E8C65B', '#E07A2F', '#B8293D', '#6E146B', '#330742'],
    ['0.12', '0.24', '0.45', '0.8', '1.35', '2.2', '3.5+']
  )
};

export function globalAerosolRaster(runTime?: string, validTime?: string): WeatherRasterLayer {
  return {
    legend: globalAerosolLegend,
    attribution: 'NOAA GEFS-Aerosols · 0.25° global',
    labelAr: 'إجمالي الهباء الجوي العالمي (غبار ودخان وملوثات) · NOAA GEFS · دقة 0.25°',
    labelEn: 'Global total aerosols (dust, smoke, haze) · NOAA GEFS · 0.25°',
    maxZoom: 10,
    noteAr: 'عمق بصري لإجمالي الهباء الجوي (غبار، دخان حرائق، عوالق وملوثات) للعالم كله كل 3 ساعات',
    noteEn: 'Total aerosol optical depth (dust, wildfire smoke, haze and pollutants) globally every 3 hours',
    opacity: 0.78,
    runTime,
    supportsForecast: true,
    tileSize: 512,
    tileUrl: '',
    timeKind: 'instant',
    validTime
  };
}

const dustLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'رصد بالألوان (وليس أرقامًا)',
  unitEn: 'Colour observation (no numbers)',
  bands: makeBands(['#F25CD3', '#7A1426'], ['غبار / dust', 'غيوم عالية سميكة / thick high cloud'])
};

function eumetsatDustRaster(imageTime?: string): WeatherRasterLayer {
  return {
    legend: dustLegend,
    attribution: '© EUMETSAT 2026 · Meteosat-12 (MTG) Dust RGB',
    labelAr: 'يومتسات · رصد الغبار من Meteosat-12 · كل 10 دقائق',
    labelEn: 'EUMETSAT · Meteosat-12 dust RGB · every 10 min',
    maxZoom: 8,
    noteAr: 'رصد حقيقي وليس توقعًا، ونفس الصورة لكل الأوقات: الوردي/الأرجواني القوي = غبار، الأحمر الغامق = غيوم عالية سميكة. في الليل يبدو سطح الصحراء البارد بنفسجيًا فاتحًا، وهذا ليس غبارًا',
    noteEn: 'Real observation, not a forecast (same image for every step): strong pink/magenta = dust, dark red = thick high cloud. At night the cold desert surface looks pale violet; that is not dust',
    opacity: 0.75,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: imageTime ? mtgDustTileUrl(imageTime) : '',
    timeKind: 'observation',
    validTime: imageTime
  };
}

let cachedPolarDate: { at: number; date: string } | null = null;
const POLAR_DATE_TTL = 30 * 60 * 1000;

/**
 * Newest globally complete UTC calendar date for NASA GIBS VIIRS NOAA-20 daily polar-orbiting imagery.
 * Yesterday UTC is always a complete global mosaic (today UTC fills in gradually as orbits complete).
 */
export async function latestPolarDate(): Promise<string> {
  if (cachedPolarDate && Date.now() - cachedPolarDate.at < POLAR_DATE_TTL) {
    return cachedPolarDate.date;
  }
  const now = Date.now();
  for (let backDays = 1; backDays <= 3; backDays += 1) {
    const dateStr = new Date(now - backDays * 86400000).toISOString().slice(0, 10);
    try {
      const probe = `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${dateStr}/GoogleMapsCompatible_Level9/2/1/1.jpg`;
      const resp = await fetch(probe, { method: 'HEAD' });
      if (resp.ok) {
        cachedPolarDate = { at: Date.now(), date: dateStr };
        return dateStr;
      }
    } catch {
      // Try an older date.
    }
  }
  const fallback = new Date(now - 86400000).toISOString().slice(0, 10);
  cachedPolarDate = { at: Date.now(), date: fallback };
  return fallback;
}

/** Optional daily NASA VIIRS NOAA-20 polar-orbiting true-color satellite layer (covers Arctic & Antarctic poles). */
export function polarSatelliteRaster(dateStr?: string): WeatherRasterLayer {
  return {
    attribution: 'NASA GIBS · VIIRS NOAA-20 Corrected Reflectance (daily)',
    labelAr: 'ناسا · القمر القطبي VIIRS NOAA-20 (يغطي القطبين · يومي)',
    labelEn: 'NASA · VIIRS NOAA-20 polar satellite (covers poles · daily)',
    maxZoom: 8,
    noteAr: 'صور مرئية يومية من القمر القطبي لتغطية القطبين الشمالي والجنوبي (خارج مدى الأقمار الثابتة)',
    noteEn: 'Daily visible imagery from polar-orbiting NOAA-20 covering the Arctic and Antarctic poles',
    opacity: 0.85,
    supportsForecast: false,
    tileSize: 256,
    tileUrl: dateStr
      ? `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${dateStr}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`
      : '',
    timeKind: 'daily',
    validTime: dateStr ? `${dateStr}T12:00:00Z` : undefined
  };
}

/**
 * Whole-world satellite picture: Meteosat-12 + Meteosat-9 (EUMETSAT), Himawari-9 (JMA),
 * GOES-East/West (NOAA via NASA GIBS), composited per tile (see globalSatellite.ts).
 */
export function satelliteRaster(times?: SatTimes): WeatherRasterLayer {
  const ready = !!times && Object.values(times).some(Boolean);
  return {
    attribution: '© EUMETSAT 2026 (Meteosat-12, Meteosat-9) · JMA Himawari-9 · NOAA GOES via NASA GIBS',
    labelAr: 'أقمار صناعية ثابتة حول العالم · صورة كل 10–15 دقيقة',
    labelEn: 'Geostationary satellites worldwide · image every 10–15 min',
    maxZoom: 7,
    noteAr: 'بالنهار ألوان طبيعية، وبالليل الغيوم رمادي فاتح والأرض داكنة. القطبين خارج تغطية الأقمار الثابتة',
    noteEn: 'Natural colour by day; at night clouds light grey on a dark Earth. The poles are beyond geostationary view',
    opacity: 0.8,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: ready ? satelliteTileUrl(times as SatTimes) : '',
    timeKind: 'observation',
    validTime: times?.mtg
  };
}

export function aerosolRaster(imageTime?: string): WeatherRasterLayer {
  return eumetsatDustRaster(imageTime);
}

/**
 * Observed lightning: EUMETSAT MTG-I1 Lightning Imager, Accumulated Flash Area,
 * new frame every 5 minutes, covers lon −70…70 / lat −70…70 (whole Middle East).
 */
export function lightningRaster(imageTime?: string): WeatherRasterLayer {
  return {
    attribution: '© EUMETSAT 2026 · MTG Lightning Imager',
    labelAr: 'يومتسات · مستشعر البروق MTG · كل 5 دقائق',
    labelEn: 'EUMETSAT · MTG Lightning Imager · every 5 min',
    legend: lightningLegend,
    maxZoom: 8,
    noteAr: 'الآن: بروق رصدها القمر الصناعي فعلًا (آخر 5 دقائق). من +6 وطالع: احتمال عواصف رعدية من طاقة عدم الاستقرار CAPE (توقع)',
    noteEn: 'Now: lightning actually observed by satellite. Forecast steps: thunderstorm potential from CAPE',
    opacity: 0.95,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: imageTime ? mtgTileUrl('mtg_fd:li_afa', imageTime) : '',
    timeKind: 'observation',
    validTime: imageTime
  };
}

export const fieldSourceLabel = (layer: WeatherRasterLayer, language: Language) =>
  language === 'ar' ? layer.labelAr : layer.labelEn;
