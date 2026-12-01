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
}

const dwdBase = 'https://maps.dwd.de/geoserver/dwd/ows';
const eumetsatBase = 'https://view.eumetsat.int/geoserver/ows';

const makeBands = (colors: string[], labels: string[]): LegendBand[] =>
  colors.map((color, index) => ({ color, label: labels[index] ?? '' }));

const temperatureLegend: MapLegend = {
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

const precipitationLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'مليمتر خلال 6 ساعات',
  unitEn: 'mm / 6h',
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

const humidityLegend: MapLegend = {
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

const cloudLegend: MapLegend = {
  kind: 'bands',
  unitAr: 'غطاء سحابي ٪',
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

export function weatherRasterForField(
  field: Exclude<WeatherMapField, 'none'>,
  forecastHour: number
): WeatherRasterLayer {
  const commonDwd = {
    attribution: 'DWD Open Data · AICON/ICON',
    maxZoom: 10,
    opacity: 0.78,
    supportsForecast: true,
    tileSize: 512
  };

  if (field === 'temperature') {
    return {
      ...commonDwd,
      labelAr: 'الأرصاد الألمانية · AICON',
      labelEn: 'DWD · AICON',
      legend: temperatureLegend,
      tileUrl: dwdTile('Aicon_reg025_fd_sl_T', 'aicon_reg025_fd_sl_t2m_wmc_isoarea', forecastHour)
    };
  }
  if (field === 'precipitation') {
    return {
      ...commonDwd,
      labelAr: 'الأرصاد الألمانية · ICON · أمطار 6 ساعات',
      labelEn: 'DWD · 6-hour precipitation',
      legend: precipitationLegend,
      tileUrl: dwdTile(
        'Icon_reg025_fd_sl_TOTPREC06H',
        'icon_reg025_fd_sl_totprec06h_wmc_isoarea',
        forecastHour
      )
    };
  }
  if (field === 'wind') {
    return {
      ...commonDwd,
      labelAr: 'الأرصاد الألمانية · رياح سطحية',
      labelEn: 'DWD · surface wind',
      legend: {
        kind: 'wind',
        noteAr: 'الريشة تشير إلى اتجاه حركة الرياح، وعدد الخطوط على الذيل يبين سرعتها وفق المعيار الجوي',
        noteEn: 'The barb points with the wind; tail feathers encode speed using the meteorological standard',
        unitAr: 'عقدة',
        unitEn: 'kn'
      },
      noteAr: 'الرموز الريحية تبين الاتجاه والسرعة وفق المعيار الجوي',
      noteEn: 'Wind barbs show direction and speed using the meteorological standard',
      opacity: 0.92,
      tileUrl: dwdTile('Aicon_reg025_fd_sl_UV10M', 'aicon_reg025_fd_sl_uv10m', forecastHour)
    };
  }
  if (field === 'pressure') {
    return {
      ...commonDwd,
      labelAr: 'الأرصاد الألمانية · ضغط سطح البحر',
      labelEn: 'DWD · mean sea-level pressure',
      legend: {
        kind: 'pressure',
        noteAr: 'كل خط يصل نقاطًا لها ضغط متساو، والرقم المكتوب عليه هو الضغط عند مستوى سطح البحر',
        noteEn: 'Each isobar joins equal-pressure points; its label is mean sea-level pressure',
        unitAr: 'هكتوباسكال',
        unitEn: 'hPa'
      },
      noteAr: 'خطوط تساوي الضغط تبين مراكز المرتفعات والمنخفضات',
      noteEn: 'Isobars show high and low pressure systems',
      opacity: 0.95,
      tileUrl: dwdTile('Aicon_reg025_fd_sl_PMSL', 'aicon_reg025_fd_sl_pmsl_isoline_label', forecastHour)
    };
  }
  if (field === 'humidity') {
    return {
      ...commonDwd,
      labelAr: 'الأرصاد الألمانية · رطوبة 1000 هكتوباسكال',
      labelEn: 'DWD · 1000 hPa humidity',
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
    return {
      attribution: 'Open-Meteo (ICON/ECMWF/GFS best match)',
      gridVariable: 'cloud_cover',
      labelAr: 'أوبن ميتيو · الغطاء السحابي الكلي',
      labelEn: 'Open-Meteo · total cloud cover',
      legend: cloudLegend,
      maxZoom: 10,
      noteAr: 'نسبة الغطاء السحابي الكلي الحقيقية لكل ساعة (منطقة الشرق الأوسط). لرؤية الغيوم المرصودة الآن فعّل الأقمار الصناعية',
      noteEn: 'Real total cloud cover per hour (Middle East). Turn on satellite for observed clouds now',
      opacity: 0.85,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: ''
    };
  }
  if (field === 'uv') {
    return {
      attribution: 'DWD · UV index',
      labelAr: 'الأرصاد الألمانية · مؤشر الأشعة اليومي',
      labelEn: 'DWD · daily UV index',
      legend: {
        kind: 'bands',
        unitAr: 'مؤشر الأشعة فوق البنفسجية',
        unitEn: 'UV index',
        // Colours sampled from DWD's own GetLegendGraphic for UVI_Global_CL.
        bands: makeBands(
          ['#4EB400', '#A0CE00', '#F7E400', '#F8B600', '#F88700', '#F85900', '#E82C0E', '#D8001D', '#FF0099', '#B54CFF', '#998CFF', '#D58CBC', '#EAA8D3', '#F4C8E5'],
          ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '> 13']
        )
      },
      maxZoom: 8,
      noteAr: 'قيمة يومية قصوى (ظهرًا مع سماء صافية)؛ تتغير كل يوم وليس كل ساعة',
      noteEn: 'Daily clear-sky noon maximum; changes per day, not per hour',
      opacity: 0.7,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: `${dwdBase}?service=WMS&version=1.1.1&request=GetMap&layers=dwd:UVI_Global_CL&styles=`
        + '&format=image/png&transparent=true&width=512&height=512&srs=EPSG:3857&bbox={bbox-epsg-3857}'
        + `&time=${forecastValidTime(forecastHour, 'UVI_Global_CL')}`
    };
  }
  return eumetsatDustRaster();
}

const eumetsatTile = (layer: string) =>
  `${eumetsatBase}?service=WMS&version=1.1.1&request=GetMap&layers=${layer}&styles=`
  + '&format=image/png&transparent=true&width=512&height=512&srs=EPSG:3857&bbox={bbox-epsg-3857}'
  // Round to 10 minutes so the browser cache is reused and a new frame is fetched each cycle.
  + `&_t=${Math.floor(Date.now() / 600000)}`;

function eumetsatDustRaster(): WeatherRasterLayer {
  return {
    attribution: '© EUMETSAT 2026 · Meteosat IODC Dust RGB',
    labelAr: 'يومتسات · رصد الغبار (آخر 15 دقيقة)',
    labelEn: 'EUMETSAT · dust RGB (latest 15 min)',
    maxZoom: 8,
    noteAr: 'رصد حقيقي وليس توقعًا: اللون الوردي/الأرجواني الفاتح = غبار، الأحمر الداكن = غيوم عالية سميكة',
    noteEn: 'Observation, not forecast: pink/magenta = dust, dark red = thick high cloud',
    opacity: 0.75,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: eumetsatTile('msg_iodc:rgb_dust')
  };
}

export function satelliteRaster(): WeatherRasterLayer {
  return {
    attribution: '© EUMETSAT 2026 · Meteosat IODC',
    labelAr: 'يومتسات · قمر ميتيوسات فوق المحيط الهندي · كل 15 دقيقة',
    labelEn: 'EUMETSAT · Meteosat IODC · every 15 min',
    maxZoom: 8,
    noteAr: 'صورة الأشعة تحت الحمراء: الأبيض الساطع = غيوم عالية/عواصف، تعمل ليلًا ونهارًا',
    noteEn: 'Infrared: bright white = high cloud/storms; works day and night',
    opacity: 0.72,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: eumetsatTile('msg_iodc:ir108')
  };
}

export function aerosolRaster(_forecastHour: number): WeatherRasterLayer {
  return eumetsatDustRaster();
}

/**
 * Observed lightning: EUMETSAT MTG-I1 Lightning Imager, Accumulated Flash Area,
 * new frame every 5 minutes, covers lon −70…70 / lat −70…70 (whole Middle East).
 */
export function lightningRaster(): WeatherRasterLayer {
  return {
    attribution: '© EUMETSAT 2026 · MTG Lightning Imager',
    labelAr: 'يومتسات · مستشعر البروق MTG · كل 5 دقائق',
    labelEn: 'EUMETSAT · MTG Lightning Imager · every 5 min',
    legend: lightningLegend,
    maxZoom: 8,
    noteAr: 'الآن: بروق رصدها القمر الصناعي فعليًا. التوقعات (+6 فما فوق): احتمال العواصف الرعدية من طاقة عدم الاستقرار CAPE',
    noteEn: 'Now: lightning actually observed by satellite. Forecast steps: thunderstorm potential from CAPE',
    opacity: 0.95,
    supportsForecast: false,
    tileSize: 512,
    tileUrl: `${eumetsatBase}?service=WMS&version=1.1.1&request=GetMap&layers=mtg_fd:li_afa&styles=`
      + '&format=image/png&transparent=true&width=512&height=512&srs=EPSG:3857&bbox={bbox-epsg-3857}'
      + `&_t=${Math.floor(Date.now() / 300000)}`
  };
}

export const fieldSourceLabel = (layer: WeatherRasterLayer, language: Language) =>
  language === 'ar' ? layer.labelAr : layer.labelEn;
