import { Language, WeatherMapField } from '../types';
import { dwdReferenceTime, forecastValidTime } from './dwdRuns';
import { mtgTileUrl } from './mtgImagery';
import {
  mtgDustTileUrl,
  mtgFogTileUrl,
  polarTileUrl,
  satelliteTileUrl,
  type SatChannel,
  type SatTimes
} from './globalSatellite';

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

// Avoids ocean-matching blues so rain over the Mediterranean is never confused with sea water.
export const precipitationLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'مجموع المطر بالمليمتر (6 ساعات)',
  unitEn: 'Rain total, mm (6 hours)',
  bands: makeBands(
    [
      'rgba(0, 0, 0, 0.078431375)', '#D9F99D', '#BEF264', '#86EFAC', '#22C55E', '#16A34A',
      '#84CC16', '#FACC15', '#F59E0B', '#EA580C', '#EF4444', '#DC2626',
      '#E11D48', '#C026D3', '#9333EA', '#E9D5FF', '#FFFFFF'
    ],
    [
      '< 0.1', '0.1 – 0.3', '0.3 – 0.7', '0.7 – 1.5', '1.5 – 3.5', '3.5 – 7',
      '7 – 12', '12 – 18', '18 – 25', '25 – 35', '35 – 50', '50 – 70',
      '70 – 90', '90 – 125', '125 – 200', '200 – 300', '> 300'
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
      '#CBFFCC', '#66DC81', '#00BF00', '#007801'
    ],
    [
      '0 – 15', '15 – 30', '30 – 45', '45 – 60', '60 – 70',
      '70 – 80', '80 – 90', '90 – 95', '95 – 100'
    ]
  )
};

export const cloudLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'نسبة الغطاء السحابي ٪',
  unitEn: 'Cloud cover %',
  bands: makeBands(['#C9D0DB', '#A7B1C2', '#7F8BA1', '#5A6680'], ['10 – 30', '30 – 60', '60 – 90', '> 90'])
};

export const gustsLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'عقدة (العقدة ≈ 1.85 كم/س)',
  unitEn: 'knots (1 kn ≈ 1.85 km/h)',
  noteAr: 'أقوى هبّات الرياح المتوقعة على ارتفاع 10 أمتار',
  noteEn: 'Peak expected 10 m wind gusts',
  bands: makeBands(
    ['#CCFBF1', '#6EE7B7', '#34D399', '#FACC15', '#FB923C', '#EF4444', '#BE123C', '#9333EA', '#F5D0FE'],
    ['< 8', '8 – 15', '15 – 22', '22 – 30', '30 – 40', '40 – 52', '52 – 65', '65 – 85', '> 85']
  )
};

export const ptypeLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'نوع الهطول السطحي',
  unitEn: 'Precipitation type',
  bands: makeBands(
    ['#22C55E', '#0EA5E9', '#F472B6', '#EF4444', '#A855F7'],
    ['مطر / Rain', 'ثلج / Snow', 'مطر وثلج / Mix', 'مطر متجمد / Freezing', 'برد وجليد / Ice']
  )
};

export const fogLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'مدى الرؤية الأفقية (كم)',
  unitEn: 'Horizontal visibility (km)',
  noteAr: 'الأصفر يشير إلى ضباب كثيف (رؤية أقل من 1 كم)',
  noteEn: 'Yellow highlights dense fog (visibility below 1 km)',
  bands: makeBands(
    ['#FEF08A', '#FDE047', '#FACC15', '#E2E8F0', '#CBD5E1', '#94A3B8'],
    ['< 0.25', '0.25 – 0.6', '0.6 – 1.0', '1.0 – 2.5', '2.5 – 5.0', '5 – 7']
  )
};

export const temp850Legend: MapLegend = {
  kind: 'bands',
  unitAr: 'حرارة 850 هكتوباسكال (°م · ارتفاع ~1.5 كم)',
  unitEn: '850 hPa temperature (°C · ~1.5 km altitude)',
  noteAr: 'خط الصفر المئوي (الأبيض) يحدد الكتل القطبية وفرص تساقط الثلوج',
  noteEn: 'The 0 °C isotherm (white) marks cold air masses and snow potential',
  bands: makeBands(
    ['#4C1D95', '#7E22CE', '#2563EB', '#38BDF8', '#BAE6FD', '#FFFFFF', '#86EFAC', '#FDE047', '#FB923C', '#EF4444', '#991B1B', '#450A0A'],
    ['< −30', '−24', '−16', '−8', '−2', '0°', '+4', '+10', '+16', '+22', '+28', '> +34']
  )
};

export const z500Legend: MapLegend = {
  kind: 'bands',
  unitAr: 'ارتفاع الجهد 500 هكتوباسكال (ديكامتر · dam)',
  unitEn: '500 hPa geopotential height (dam)',
  noteAr: 'الأزرق والبنفسجي = أخاديد ومنخفضات علوية، البرتقالي والأحمر = مرتفعات علوية',
  noteEn: 'Blue/purple = upper troughs; orange/red = upper ridges',
  bands: makeBands(
    ['#581C87', '#3B82F6', '#06B6D4', '#22C55E', '#A3E635', '#FACC15', '#FB923C', '#EF4444', '#991B1B'],
    ['492', '510', '528', '546', '558', '568', '576', '584', '594+']
  )
};

export const jet250Legend: MapLegend = {
  kind: 'bands',
  unitAr: 'التيار النفاث 250 هكتوباسكال (عقدة · ~10 كم)',
  unitEn: '250 hPa jet stream (knots · ~10 km altitude)',
  bands: makeBands(
    ['#38BDF8', '#22C55E', '#FACC15', '#F97316', '#EF4444', '#D946EF', '#FFFFFF'],
    ['50', '70', '90', '115', '140', '165', '180+']
  )
};

export const pressureColorLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'هكتوباسكال (سطح البحر)',
  unitEn: 'hPa (sea level)',
  noteAr: 'خطوط الضغط كل 4 هكتوباسكال (وكل 2 عند التقريب) · L أحمر = منخفض، H أزرق = مرتفع · الجسيمات تُظهر حركة الرياح السطحية',
  noteEn: 'Isobars every 4 hPa (2 hPa when zoomed in) · Red L = low, blue H = high · Streamlines show surface wind circulation',
  bands: makeBands(
    ['#581C87', '#7C3AED', '#2563EB', '#0284C7', '#06B6D4', '#2DD4BF', '#A7F3D0', '#FDE047', '#FB923C', '#EF4444', '#991B1B'],
    ['< 964', '976', '988', '996', '1004', '1010', '1013', '1018', '1024', '1032', '1042+']
  )
};

export const observedLightningLegend: MapLegend = {
  kind: 'bands',
  primaryLabelAr: 'بروق مرصودة (آخر 5 دقائق)',
  primaryLabelEn: 'Observed lightning (last 5 min)',
  bands: makeBands(
    ['#FFF3B0', '#FFC94A', '#FF7A1A', '#D7191C'],
    ['قليلة / light', 'متوسطة / moderate', 'كثيفة / dense', 'شديدة / intense']
  ),
  unitAr: 'كثافة ومضات القمر الصناعي',
  unitEn: 'Satellite flash density'
};

export const capeForecastLegend: MapLegend = {
  kind: 'bands',
  primaryLabelAr: 'احتمال العواصف الرعدية (CAPE)',
  primaryLabelEn: 'Thunderstorm potential (CAPE)',
  bands: makeBands(['#FFF578', '#FFC828', '#FF7800', '#DC143C', '#9600A0'], ['250', '500', '1000', '2000', '3000+']),
  unitAr: 'جول/كغ',
  unitEn: 'J/kg'
};

export const lightningLegend: MapLegend = observedLightningLegend;

export const satIrLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'حرارة قمم السحب بالأشعة تحت الحمراء (°م)',
  unitEn: 'IR cloud-top brightness temperature (°C)',
  noteAr: 'السحب الرعدية الشاهقة تظهر بالأصفر والأحمر والبنفسجي (قمم شديدة البرودة)',
  noteEn: 'Deep convective tops stand out in yellow, red and magenta (very cold tops)',
  bands: makeBands(
    ['#1E293B', '#7C93B0', '#20B8E8', '#F5D632', '#E5283C', '#E040E0', '#FFFFFF'],
    ['سطح دافئ / Warm surface', 'سحب منخفضة / Low cloud', '−25°', '−45°', '−60°', '−70°', '< −80°']
  )
};

export const satWvLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'بخار الماء والكتل الهوائية (الأقمار الثابتة العالمية)',
  unitEn: 'Water vapor & Air Mass RGB (5 global satellites)',
  noteAr: 'الأحمر/البرتقالي = هواء جاف علوي وأخاديد نفاثة، الأخضر = كتل مدارية رطبة، الأزرق = كتل قطبية باردة، الأبيض = سحب عليا سميكة',
  noteEn: 'Red/orange = dry upper jet troughs; olive-green = warm moist air; blue = cold polar air; white = thick high clouds',
  bands: makeBands(
    ['#B83227', '#4D7A3B', '#2C56A8', '#F8FAFC'],
    ['هواء جاف علوي / Dry jet', 'كتلة مدارية / Warm moist', 'كتلة قطبية / Cold polar', 'سحب عليا / High cloud']
  )
};

export const observedFogLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'رصد الضباب والسحب المنخفضة (عالمي)',
  unitEn: 'Observed fog & global low visibility',
  noteAr: 'فوق الشرق الأوسط وأفريقيا وأوروبا وغرب/جنوب آسيا من Meteosat-12/9، وباقي العالم من تحليل الضباب والرؤية العالمي NOAA GFS',
  noteEn: 'Meteosat-12/9 Fog RGB over MENA, Africa, Europe & W/S Asia, paired with global NOAA GFS fog & visibility outside the disc',
  bands: makeBands(
    ['#6482B4', '#4ECDC4', '#FEF08A', '#F7D060', '#C0392B'],
    ['رؤية صافية (GFS) / Clear (GFS)', 'ضباب القمر / Sat fog', 'ضباب عالمي (GFS) / Global fog', 'سحب متوسطة / Mid cloud', 'سحب عالية / High cloud']
  )
};

export const radarLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'شدة الانعكاس بالديسيبل',
  unitEn: 'Reflectivity · dBZ',
  noteAr: 'التظليل الداكن يعني «خارج تغطية الرادار الأرضي» (وليس بالضرورة انعدام المطر). التوقع قصير المدى (+10 إلى +60 د) يُحسب بتحريك السحب الممطرة',
  noteEn: 'Dark shaded areas are outside ground radar coverage (not necessarily dry). Short-term nowcast (+10…+60 min) advects recent radar echoes',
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

const dwdTiming = (layer: string, hours: number, now = Date.now()) => ({
  runTime: dwdReferenceTime(layer, now),
  validTime: forecastValidTime(hours, layer, now)
});

const dwdTile = (
  layer: string,
  style: string,
  hours: number,
  extra = '',
  now = Date.now()
) =>
  `${dwdBase}?service=WMS&version=1.1.1&request=GetMap`
  + `&layers=dwd:${layer}&styles=${style}`
  + '&format=image/png&transparent=true&width=512&height=512'
  + '&interpolations=bilinear'
  + '&srs=EPSG:3857&bbox={bbox-epsg-3857}'
  + `&time=${forecastValidTime(hours, layer, now)}`
  + `&dim_reference_time=${dwdReferenceTime(layer, now)}${extra}`;

export function weatherRasterForField(
  field: Exclude<WeatherMapField, 'none'>,
  forecastHour: number,
  dustImageTime?: string,
  variant: 'default' | 'icon' = 'default',
  now = Date.now()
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
      ...dwdTiming('Icon_reg025_fd_sl_T2M', forecastHour, now),
      labelAr: 'الأرصاد الألمانية · نموذج ICON · حرارة على ارتفاع 2 م',
      labelEn: 'DWD · ICON model · 2 m temperature',
      legend: temperatureLegend,
      timeKind: 'instant',
      tileUrl: dwdTile('Icon_reg025_fd_sl_T2M', 'icon_reg025_fd_sl_t2m_wmc_isoarea', forecastHour, '', now)
    };
  }
  if (field === 'temperature') {
    return {
      ...commonDwd,
      ...dwdTiming('Aicon_reg025_fd_sl_T', forecastHour, now),
      labelAr: 'الأرصاد الألمانية · نموذج AICON · حرارة على ارتفاع 2 م',
      labelEn: 'DWD · AICON model · 2 m temperature',
      legend: temperatureLegend,
      timeKind: 'instant',
      tileUrl: dwdTile('Aicon_reg025_fd_sl_T', 'aicon_reg025_fd_sl_t2m_wmc_isoarea', forecastHour, '', now)
    };
  }
  if (field === 'precipitation') {
    const rainValid = forecastValidTime(forecastHour, 'Icon_reg025_fd_sl_TOTPREC06H', now);
    return {
      ...commonDwd,
      opacity: 0.74,
      ...dwdTiming('Icon_reg025_fd_sl_TOTPREC06H', forecastHour, now),
      windowStart: new Date(Date.parse(rainValid) - 6 * 3600000).toISOString(),
      labelAr: 'الأرصاد الألمانية · نموذج ICON · مجموع المطر كل 6 ساعات',
      labelEn: 'DWD · ICON model · 6-hour rain total',
      legend: precipitationLegend,
      timeKind: 'window6h',
      tileUrl: dwdTile(
        'Icon_reg025_fd_sl_TOTPREC06H',
        'icon_reg025_fd_sl_totprec06h_wmc_isoarea',
        forecastHour,
        '',
        now
      )
    };
  }
  if (field === 'wind') {
    const icon = variant === 'icon';
    const layer = icon ? 'Icon_reg025_fd_sl_UV10M' : 'Aicon_reg025_fd_sl_UV10M';
    return {
      ...commonDwd,
      ...(icon ? { attribution: 'DWD Open Data · ICON' } : {}),
      ...dwdTiming(layer, forecastHour, now),
      timeKind: 'instant',
      labelAr: `الأرصاد الألمانية · نموذج ${icon ? 'ICON' : 'AICON'} · رياح على ارتفاع 10 م`,
      labelEn: `DWD · ${icon ? 'ICON' : 'AICON'} model · 10 m wind`,
      legend: {
        kind: 'wind',
        noteAr: 'السهم والجسيمات تشير لجهة حركة الريح، واللون يمثل السرعة بالعقدة (العقدة ≈ 1.85 كم/س)',
        noteEn: 'Arrows and streamlines show wind direction; colour represents speed in knots (1 kn ≈ 1.85 km/h)',
        unitAr: 'عقدة',
        unitEn: 'kn'
      },
      noteAr: 'رياح من النماذج العالمية مع جسيمات وأسهم تفاعلية',
      noteEn: 'Global model wind with animated streamlines and arrows',
      opacity: 0.9,
      tileUrl: icon
        ? dwdTile(layer, 'icon_reg025_fd_sl_uv10m_wmc_windbarbs', forecastHour, '', now)
        : dwdTile(layer, 'aicon_reg025_fd_sl_uv10m', forecastHour, '', now)
    };
  }
  if (field === 'gusts') {
    return {
      attribution: 'ECMWF IFS · NOAA GFS · DWD ICON',
      labelAr: 'هبّات الرياح المتوقعة على ارتفاع 10 م',
      labelEn: 'Expected 10 m wind gusts',
      legend: gustsLegend,
      maxZoom: 10,
      opacity: 0.78,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'ptype') {
    return {
      attribution: 'ECMWF IFS · NOAA GFS',
      labelAr: 'نوع الهطول السطحي (مطر / ثلج / مطر متجمد / برد)',
      labelEn: 'Surface precipitation type (rain / snow / freezing / ice)',
      legend: ptypeLegend,
      maxZoom: 10,
      opacity: 0.82,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'fog') {
    return {
      attribution: 'NOAA GFS · Surface visibility & fog',
      labelAr: 'الضباب ومدى الرؤية الأفقية السطحية',
      labelEn: 'Fog & horizontal surface visibility',
      legend: fogLegend,
      maxZoom: 10,
      opacity: 0.8,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'temp850') {
    return {
      attribution: 'ECMWF IFS · NOAA GFS · 850 hPa',
      labelAr: 'حرارة طبقة 850 هكتوباسكال (الكتل الهوائية والثلوج)',
      labelEn: '850 hPa temperature (air masses & snow level)',
      legend: temp850Legend,
      maxZoom: 10,
      opacity: 0.78,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'z500') {
    return {
      attribution: 'ECMWF IFS · NOAA GFS · 500 hPa',
      labelAr: 'ارتفاع الجهد الجيوبوتنشل 500 هكتوباسكال (الأخاديد والمنخفضات العلوية)',
      labelEn: '500 hPa geopotential height (upper troughs & ridges)',
      legend: z500Legend,
      maxZoom: 10,
      opacity: 0.74,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'jet250') {
    return {
      attribution: 'ECMWF IFS · NOAA GFS · 250 hPa',
      labelAr: 'التيار النفاث العلوي 250 هكتوباسكال (~10 كم)',
      labelEn: '250 hPa upper-level jet stream (~10 km)',
      legend: jet250Legend,
      maxZoom: 10,
      opacity: 0.82,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'pressure') {
    return {
      ...commonDwd,
      ...dwdTiming('Aicon_reg025_fd_sl_PMSL', forecastHour, now),
      timeKind: 'instant',
      labelAr: 'الضغط عند سطح البحر ومراكز المنخفضات والمرتفعات',
      labelEn: 'Mean sea-level pressure, highs, lows & storm tracks',
      legend: {
        kind: 'pressure',
        noteAr: 'كل خط يصل نقاطًا لها ضغط متساوٍ (هكتوباسكال)، ورمزا L وH يحددان مراكز المنخفضات والمرتفعات',
        noteEn: 'Each isobar joins equal-pressure points (hPa); L and H mark low and high pressure centres',
        unitAr: 'هكتوباسكال',
        unitEn: 'hPa'
      },
      noteAr: 'خطوط تساوي الضغط ومراكز L/H ومسارات المنخفضات',
      noteEn: 'Isobars, H/L centres and storm tracks',
      opacity: 0.95,
      tileUrl: dwdTile('Aicon_reg025_fd_sl_PMSL', 'aicon_reg025_fd_sl_pmsl_isoline_label', forecastHour, '', now)
    };
  }
  if (field === 'humidity') {
    return {
      ...commonDwd,
      ...dwdTiming('Icon_reg025_fd_pl_RELHUM', forecastHour, now),
      timeKind: 'instant',
      labelAr: 'الرطوبة النسبية على ارتفاع 2 م',
      labelEn: '2 m relative humidity',
      legend: humidityLegend,
      tileUrl: dwdTile(
        'Icon_reg025_fd_pl_RELHUM',
        'icon_reg025_fd_pl_relhum_wmc_isoarea_scheme',
        forecastHour,
        '&elevation=1000',
        now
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
        maxZoom: 7,
        noteAr: 'الآن = غيوم مرصودة فعلًا من الأقمار الصناعية (ليست توقعًا). تقدّم في شريط الوقت لرؤية التوقع',
        noteEn: 'Now = clouds actually observed by satellite (not a forecast). Advance the timeline for the forecast',
        observedClouds: true,
        opacity: 0.9,
        supportsForecast: true,
        tileSize: 512,
        tileUrl: '',
        timeKind: 'observation'
      };
    }
    return {
      attribution: 'ECMWF IFS · NOAA GFS · DWD ICON',
      gridVariable: 'cloud_cover',
      labelAr: 'توقع غطاء الغيوم العالمي',
      labelEn: 'Global cloud-cover forecast',
      legend: cloudLegend,
      maxZoom: 10,
      noteAr: 'توقع غطاء الغيوم من النموذج المختار؛ للغيوم المرصودة الآن اختر «الآن»',
      noteEn: 'Model cloud-cover forecast; pick "Now" for real observed satellite clouds',
      opacity: 0.85,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  if (field === 'uv') {
    return {
      attribution: 'NOAA GFS / DWD · Hourly UV index',
      labelAr: 'مؤشر الأشعة فوق البنفسجية الساعي (معدّل حسب الغيوم وزاوية الشمس)',
      labelEn: 'Hourly UV index (sun-elevation & cloud adjusted)',
      runTime: undefined,
      timeKind: 'instant',
      validTime: forecastValidTime(forecastHour, 'UVI_Global_CL', now),
      legend: uvLegend,
      maxZoom: 8,
      noteAr: 'يتغيّر كل خطوة زمنية حسب ارتفاع الشمس والغيوم، ويصبح صفرًا تلقائيًا في الليل',
      noteEn: 'Updates each step by solar elevation and cloud cover — automatically 0 at night',
      opacity: 0.72,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: `${dwdBase}?service=WMS&version=1.1.1&request=GetMap&layers=dwd:UVI_Global_CL&styles=`
        + '&format=image/png&transparent=true&width=512&height=512&srs=EPSG:3857&bbox={bbox-epsg-3857}'
        + `&time=${forecastValidTime(forecastHour, 'UVI_Global_CL', now)}`
    };
  }
  if (field === 'aerosol') {
    return globalAerosolRaster();
  }
  if (field === 'dust') {
    return {
      legend: globalDustLegend,
      attribution: 'NOAA GEFS-Aerosols · 0.25° global',
      labelAr: 'توقع الغبار الصحراوي العالمي · NOAA GEFS',
      labelEn: 'Global mineral dust forecast · NOAA GEFS',
      maxZoom: 10,
      noteAr: 'لا تتوفر بيانات توقع الغبار الصحراوي لهذا الوقت (مدى NOAA GEFS حتى +120 ساعة)',
      noteEn: 'Mineral dust forecast is unavailable for this time (NOAA GEFS horizon is +120 h)',
      opacity: 0.76,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: 'instant'
    };
  }
  return eumetsatDustRaster(dustImageTime);
}

export const uvLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'مؤشر الأشعة فوق البنفسجية (ساعي)',
  unitEn: 'Hourly UV index',
  noteAr: 'الأزرق الداكن يُظهر نصف الكرة الليلي (مؤشر الأشعة = 0)',
  noteEn: 'Dark navy indicates the nighttime hemisphere (UV index = 0)',
  bands: makeBands(
    ['#0B1528', '#2E7D14', '#4EB400', '#A0CE00', '#F7E400', '#F8B600', '#F88700', '#F85900', '#E82C0E', '#D8001D', '#FF0099', '#B54CFF', '#998CFF', '#D58CBC', '#EAA8D3', '#F4C8E5'],
    ['ليل (0) / Night (0)', '< 1', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '> 13']
  )
};

export const globalDustLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'توقع الغبار الصحراوي (AOD 550 نانومتر)',
  unitEn: 'Mineral dust forecast (AOD 550 nm)',
  noteAr: 'الأزرق السماوي يعني هواءً صافيًا خاليًا من الغبار الصحراوي (AOD < 0.05) والأصفر/البرتقالي غبارًا نشطًا',
  noteEn: 'Sky blue indicates clean dust-free air (AOD < 0.05); amber/orange indicates active dust plumes',
  bands: makeBands(
    ['#5BB8E8', '#C6DF8C', '#F2C14E', '#EB8A2F', '#D6511E', '#A91F24', '#7A0E4D', '#420636'],
    ['هواء صافٍ / Clean air', '0.05', '0.1', '0.25', '0.5', '1.0', '1.8', '3.2+']
  )
};

export const globalAerosolLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'توقع إجمالي الهباء الجوي — غبار ودخان (AOD 550 نانومتر)',
  unitEn: 'Total aerosol forecast — dust & smoke (AOD 550 nm)',
  noteAr: 'الأزرق الفاتح يعني هواءً صافيًا منخفض الهباء الجوي (AOD < 0.12)',
  noteEn: 'Light blue indicates clean low-aerosol air (AOD < 0.12)',
  bands: makeBands(
    ['#A8D0EC', '#B8DDF2', '#7EC4CF', '#E8C65B', '#E07A2F', '#B8293D', '#6E146B', '#330742'],
    ['هواء صافٍ / Clean air', '0.12', '0.24', '0.45', '0.8', '1.35', '2.2', '3.5+']
  )
};

export function globalAerosolRaster(runTime?: string, validTime?: string): WeatherRasterLayer {
  return {
    legend: globalAerosolLegend,
    attribution: 'NOAA GEFS-Aerosols · 0.25° global',
    labelAr: 'توقع إجمالي الهباء الجوي (غبار ودخان وملوثات) · NOAA GEFS',
    labelEn: 'Total aerosol forecast (dust, smoke, haze) · NOAA GEFS',
    maxZoom: 10,
    noteAr: 'توقع رقمي للعمق البصري لإجمالي الهباء الجوي (غبار صحراوي + دخان حرائق + ملوثات)',
    noteEn: 'Numerical forecast of total aerosol optical depth (mineral dust, smoke and haze)',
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
  unitAr: 'رصد حيّ بالألوان من القمر الصناعي (وليس توقعًا)',
  unitEn: 'Live satellite colour observation (not a forecast)',
  bands: makeBands(['#F25CD3', '#7A1426'], ['غبار مرصود / Observed dust', 'غيوم عالية سميكة / Thick high cloud'])
};

export function eumetsatDustRaster(times?: string | SatTimes): WeatherRasterLayer {
  const ready = typeof times === 'string' ? !!times : !!times && Object.values(times).some(Boolean);
  const validTime = typeof times === 'string' ? times : (times?.mtg ?? times?.iodc ?? times?.himawari ?? times?.goesEast);
  return {
    legend: dustLegend,
    attribution: '© EUMETSAT 2026 (Meteosat-12/9) · JMA (Himawari-9) · NOAA/NASA GIBS (GOES-East/West) Dust RGB',
    labelAr: 'رصد الغبار العالمي بالقمر الصناعي · 5 أقمار ثابتة',
    labelEn: 'Global observed dust (satellite) · 5 geostationary satellites',
    maxZoom: 8,
    noteAr: 'رصد حيّ عالمي للغبار عبر الأقمار الخمسة (الشرق الأوسط وأفريقيا وأوروبا وآسيا وأستراليا والأمريكتين): الوردي/الأرجواني = غبار، الأحمر الداكن = سحب عالية. لتغطية القطبين وتوقعات 10 أيام اختر «توقع الغبار الصحراوي»',
    noteEn: 'Live 5-satellite global Dust RGB (MENA, Africa, Europe, Asia, Australia & Americas): pink/magenta = dust, dark red = high cloud. Use "Dust forecast" for poles & 10-day forecast',
    opacity: 0.72,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: ready ? mtgDustTileUrl(times as string | SatTimes) : '',
    timeKind: 'observation',
    validTime
  };
}

export function observedFogRaster(times?: string | SatTimes): WeatherRasterLayer {
  const ready = typeof times === 'string' ? !!times : !!(times?.mtg || times?.iodc);
  const validTime = typeof times === 'string' ? times : (times?.mtg ?? times?.iodc);
  return {
    legend: observedFogLegend,
    attribution: '© EUMETSAT 2026 (Meteosat-12/9 Fog RGB) · NOAA GFS Global Visibility',
    labelAr: 'رصد الضباب والسحب المنخفضة · Meteosat-12/9 + تغطية عالمية',
    labelEn: 'Observed fog & low clouds · Meteosat-12/9 + global coverage',
    maxZoom: 8,
    noteAr: 'رصد حيّ للضباب والسحب المنخفضة عبر Meteosat-12/9 فوق الشرق الأوسط وأفريقيا وأوروبا وغرب/جنوب آسيا، وتكملة عالمية لتحليل الضباب (NOAA GFS) فوق شرق آسيا وأستراليا والمحيط الهادئ والأمريكتين',
    noteEn: 'Live Meteosat-12/9 Fog RGB over MENA, Africa, Europe & W/S Asia, seamlessly extended with global NOAA GFS fog/visibility across East Asia, Australia, Pacific & Americas',
    opacity: 0.72,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: ready ? mtgFogTileUrl(times as string | SatTimes) : '',
    timeKind: 'observation',
    validTime
  };
}

let cachedPolarDate: { at: number; date: string } | null = null;
const POLAR_DATE_TTL = 30 * 60 * 1000;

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

export function polarSatelliteRaster(dateStr?: string): WeatherRasterLayer {
  return {
    attribution: 'NASA GIBS · VIIRS NOAA-20/21 TrueColor + Band I5 Night Thermal IR',
    labelAr: 'ناسا · الأقمار القطبية المدمجة VIIRS NOAA-20 وNOAA-21 + أشعة تحت حمراء لليل القطبي',
    labelEn: 'NASA · Multi-satellite VIIRS NOAA-20/21 + Polar Night Thermal IR',
    maxZoom: 8,
    noteAr: 'دمج يومي بلا فجوات بين قمري NOAA-20 وNOAA-21 (مرئي بالنهار + أشعة تحت حمراء حرارية تغطي الليل القطبي بالكامل)',
    noteEn: 'Gap-free daily mosaic combining NOAA-20 & NOAA-21 visible orbits with 375 m thermal IR for full Polar Night coverage',
    opacity: 0.88,
    supportsForecast: false,
    tileSize: 256,
    tileUrl: dateStr ? polarTileUrl(dateStr) : '',
    timeKind: 'daily',
    validTime: dateStr ? `${dateStr}T12:00:00Z` : undefined
  };
}

export function satelliteRaster(times?: SatTimes, channel: SatChannel = 'geocolour'): WeatherRasterLayer {
  const ready = !!times && Object.values(times).some(Boolean);
  if (channel === 'ir') {
    return {
      attribution: '© EUMETSAT 2026 (Meteosat-12 IR10.5, Meteosat-9 IR10.8) · JMA Himawari-9 B13 · NOAA GOES B13',
      labelAr: 'أقمار صناعية · قناة الأشعة تحت الحمراء المحسّنة (ليلًا ونهارًا)',
      labelEn: 'Geostationary satellites · Enhanced Thermal IR (24/7)',
      legend: satIrLegend,
      maxZoom: 7,
      noteAr: 'تُظهر برودة قمم السحب الرعدية والعواصف بوضوح طوال الليل والنهار (حركة آخر ساعتين)',
      noteEn: 'Highlights cold convective cloud tops day and night (2-hour animation loop)',
      opacity: 0.84,
      supportsForecast: false,
      tileSize: 512,
      tileUrl: ready ? satelliteTileUrl(times as SatTimes, 'picture', 'ir') : '',
      timeKind: 'observation',
      validTime: times?.mtg
    };
  }
  if (channel === 'wv') {
    return {
      attribution: '© EUMETSAT 2026 (Meteosat-12/9 Air Mass) · JMA/NASA (Himawari-9) · NOAA/NASA (GOES-East/West)',
      labelAr: 'أقمار صناعية · قناة بخار الماء والكتل الهوائية (عالمي)',
      labelEn: 'Geostationary satellites · Global Water Vapor / Air Mass RGB',
      legend: satWvLegend,
      maxZoom: 7,
      noteAr: 'تغطية عالمية عبر الأقمار الخمسة بتدرّج موحّد يكشف الأخاديد الجافة والتيارات النفاثة والكتل القطبية والمدارية (حركة آخر ساعتين)',
      noteEn: 'Unified 5-satellite global Air Mass Water-Vapor RGB showing dry jet troughs, polar/tropical air masses and high clouds (2-hour loop)',
      opacity: 0.84,
      supportsForecast: false,
      tileSize: 512,
      tileUrl: ready ? satelliteTileUrl(times as SatTimes, 'picture', 'wv') : '',
      timeKind: 'observation',
      validTime: times?.mtg
    };
  }
  return {
    attribution: '© EUMETSAT 2026 (Meteosat-12, Meteosat-9) · JMA Himawari-9 · NOAA GOES via NASA GIBS',
    labelAr: 'أقمار صناعية ثابتة حول العالم · ألوان طبيعية (حركة آخر ساعتين)',
    labelEn: 'Geostationary satellites worldwide · GeoColour (2-hour loop)',
    maxZoom: 7,
    noteAr: 'بالنهار ألوان طبيعية، وبالليل الغيوم رمادي فاتح والأرض داكنة. يمكنك التبديل للأشعة تحت الحمراء أو بخار الماء',
    noteEn: 'Natural colour by day; IR clouds at night. Switch channels for Enhanced IR or Water Vapor',
    opacity: 0.82,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: ready ? satelliteTileUrl(times as SatTimes, 'picture', 'geocolour') : '',
    timeKind: 'observation',
    validTime: times?.mtg
  };
}

export function aerosolRaster(imageTime?: string): WeatherRasterLayer {
  return eumetsatDustRaster(imageTime);
}

export function lightningRaster(imageTime?: string, forecastHour = 0): WeatherRasterLayer {
  return {
    attribution: '© EUMETSAT 2026 · MTG Lightning Imager',
    labelAr: 'يومتسات · مستشعر البروق MTG · كل 5 دقائق',
    labelEn: 'EUMETSAT · MTG Lightning Imager · every 5 min',
    legend: forecastHour === 0 ? observedLightningLegend : capeForecastLegend,
    maxZoom: 8,
    noteAr: forecastHour === 0
      ? 'الآن: بروق رصدها القمر الصناعي فعلًا خلال آخر 5 دقائق'
      : 'خطوة توقع: احتمال العواصف الرعدية من طاقة عدم الاستقرار CAPE (جول/كغ)',
    noteEn: forecastHour === 0
      ? 'Now: lightning actually observed by satellite over the last 5 minutes'
      : 'Forecast step: thunderstorm potential from CAPE (J/kg)',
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
