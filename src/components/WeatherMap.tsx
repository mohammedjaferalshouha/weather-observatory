import { mapStepTime } from '../services/dwdRuns';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FiActivity,
  FiCheck,
  FiChevronDown,
  FiChevronUp,
  FiCloud,
  FiCrosshair,
  FiDroplet,
  FiEye,
  FiEyeOff,
  FiGlobe,
  FiInfo,
  FiLayers,
  FiMap,
  FiMapPin,
  FiMaximize2,
  FiMinimize2,
  FiPause,
  FiPlay,
  FiSun,
  FiThermometer,
  FiWind,
  FiX
} from 'react-icons/fi';
import type { GeoJSONSource, Map as MapLibreMap, RasterTileSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import CountryFlag from './CountryFlag';
import { translations, weatherModels } from '../constants';
import {
  fetchActiveCyclones,
  fetchRadarFrames,
  fetchWeatherMapReading
} from '../services/weatherMapService';
import {
  capeStops,
  cloudStops,
  EDGE_FADE,
  GRID_DOMAIN,
  GRID_CACHE_TTL,
  GRID_MODELS,
  GridModelKey,
  loadModelGrid,
  rainWindow,
  RegionalGrid,
  renderFieldImage
} from '../services/regionalGrid';
import { latestMtgTime } from '../services/mtgImagery';
import {
  cloudFrameFor,
  cloudFrameUrl,
  cloudImageCoordinates,
  cloudsWithModelInset,
  getCachedGlobalGridImage,
  globalFileUrl,
  gridFileForField,
  loadCloudManifest,
  loadGlobalGridImage,
  loadGlobalPressureFrame,
  loadGlobalPressureTracks,
  loadGlobalWindVectors,
  prefetchGlobalGridImage,
  satWorldUrl,
  type CloudFrame,
  type CloudManifest,
  type GlobalPressureFrame,
  type GlobalPressureTrack,
  type GlobalWindVector
} from '../services/globalClouds';
import {
  GlobalFieldShaderLayer,
  type ShaderField
} from '../services/globalFieldShader';
import {
  latestSatelliteTimes,
  onSatelliteFrameIncomplete,
  oldestSatelliteTime,
  registerSatelliteProtocol,
  satelliteListText,
  satellitesInBox,
  satelliteTileUrl,
  type SatKey,
  type SatTimes
} from '../services/globalSatellite';
import { bearing, buildTracks, findCentres, isobarFeatures, PressureTrack, trackPointAt } from '../services/pressureCentres';
import {
  FieldPlan,
  GridField,
  gridLegends,
  gridSourceLabel,
  GridState,
  gridWindLegend,
  humidityStops,
  modelName,
  Notice,
  planField,
  precipitationStops,
  singleSourceNotice,
  temperatureStops,
  windColourExpression,
  windStops
} from '../services/mapModelPlan';
import {
  aerosolRaster,
  cloudLegend,
  fieldSourceLabel,
  globalAerosolRaster,
  globalDustLegend,
  humidityLegend,
  latestPolarDate,
  lightningRaster,
  polarSatelliteRaster,
  precipitationLegend,
  radarLegend,
  satelliteRaster,
  temperatureLegend,
  uvLegend,
  weatherRasterForField
} from '../services/weatherTileService';
import type { LegendBand, MapLegend, WeatherRasterLayer } from '../services/weatherTileService';
import {
  Coordinates,
  ForecastSource,
  Language,
  TropicalCycloneFeature,
  WeatherMapField,
  WeatherModelKey
} from '../types';

interface Props {
  language: Language;
  location: Coordinates;
  forecastSource: ForecastSource;
  customBlendModels: WeatherModelKey[];
  onForecastSourceChange: (source: ForecastSource) => void;
  onLocationSelect: (location: Coordinates) => void;
  onUseCurrentLocation: () => void;
  locating: boolean;
}

type ProjectionMode = 'flat' | 'globe';

const emptyFeatureCollection = {
  type: 'FeatureCollection' as const,
  features: []
};

const fieldOptions: Array<{
  key: WeatherMapField;
  ar: string;
  en: string;
  icon: React.ReactNode;
}> = [
  { key: 'none', ar: 'بدون حقل طقس', en: 'No weather field', icon: <FiMap /> },
  { key: 'temperature', ar: 'الحرارة', en: 'Temperature', icon: <FiThermometer /> },
  { key: 'precipitation', ar: 'الهطول', en: 'Precipitation', icon: <FiDroplet /> },
  { key: 'clouds', ar: 'الغيوم', en: 'Clouds', icon: <FiCloud /> },
  { key: 'wind', ar: 'الرياح', en: 'Wind', icon: <FiWind /> },
  { key: 'humidity', ar: 'الرطوبة', en: 'Humidity', icon: <FiDroplet /> },
  { key: 'pressure', ar: 'الضغط', en: 'Pressure', icon: <FiActivity /> },
  { key: 'uv', ar: 'الأشعة', en: 'UV', icon: <FiSun /> },
  { key: 'dust', ar: 'الغبار', en: 'Dust', icon: <FiWind /> }
];

/** Labels written «عربي / English» show only the page language (no mixed text in Arabic). */
const bandText = (label?: string) => {
  if (!label || !label.includes(' / ')) return label;
  const [ar, en] = label.split(' / ');
  return document.documentElement.lang === 'en' ? en : ar;
};

const LegendStrip = ({
  bands,
  label
}: {
  bands: LegendBand[];
  label?: string;
}) => (
  <div className="map-legend-series">
    {label && <strong className="map-legend-series-label">{label}</strong>}
    <div
      className="map-legend-band-strip"
      dir="ltr"
      style={{ gridTemplateColumns: `repeat(${bands.length}, minmax(4px, 1fr))` }}
    >
      {bands.map((band, index) => (
        <span
          key={`${band.label}-${index}`}
          aria-hidden="true"
          style={{ backgroundColor: band.color }}
        />
      ))}
    </div>
    <div className="map-legend-boundaries" dir="ltr">
      <span>{bandText(bands[0]?.label)}</span>
      {bands.length > 2 && <span>{bandText(bands[Math.floor((bands.length - 1) / 2)]?.label)}</span>}
      {bands.length > 1 && <span>{bandText(bands[bands.length - 1]?.label)}</span>}
    </div>
  </div>
);

const LegendBandList = ({ bands }: { bands: LegendBand[] }) => (
  <div className="map-legend-band-list" dir="ltr">
    {bands.map((band, index) => (
      <span className="map-legend-band-item" key={`${band.label}-detail-${index}`}>
        <i aria-hidden="true" style={{ backgroundColor: band.color }} />
        <b>{bandText(band.label)}</b>
      </span>
    ))}
  </div>
);

const MapLegendCard = ({
  language,
  legend,
  note,
  title,
  extras
}: {
  language: Language;
  legend: MapLegend;
  note?: string;
  title: string;
  /** Secondary layer legends when multiple overlays (radar, dust, lightning + field) are active together. */
  extras?: Array<{ title: string; legend: MapLegend }>;
}) => {
  const bands = legend.bands ?? [];
  const secondaryBands = legend.secondaryBands ?? [];
  const primaryLabel = language === 'ar' ? legend.primaryLabelAr : legend.primaryLabelEn;
  const secondaryLabel = language === 'ar' ? legend.secondaryLabelAr : legend.secondaryLabelEn;
  const unit = language === 'ar' ? legend.unitAr : legend.unitEn;
  const legendNote = language === 'ar' ? legend.noteAr : legend.noteEn;
  // Phone: the full legend (two strips, notes, the field strip under lightning) covered half
  // the map (PC review 1 Dec 2026) — start as one compact strip, details one tap away.
  const [compact, setCompact] = useState(() => isCompactMapViewport());
  const [collapsed, setCollapsed] = useState(false);
  const hasMore = !!(secondaryBands.length || (extras && extras.length > 0) || legendNote || note || legend.kind === 'bands');
  const collapseLabel = collapsed
    ? (language === 'ar' ? 'إظهار مفتاح الألوان' : 'Expand legend')
    : (language === 'ar' ? 'طي مفتاح الألوان' : 'Collapse legend');

  return (
    <section
      className={`map-color-legend glass-card${compact && !collapsed ? ' is-compact' : ''}${collapsed ? ' is-collapsed' : ''}`}
      aria-label={title}
    >
      <div className="map-color-legend-heading">
        <strong>{title}</strong>
        {unit && <span>{unit}</span>}
        <div className="map-legend-actions">
          {!collapsed && isCompactMapViewport() && hasMore && (
            <button type="button" className="map-legend-more" aria-expanded={!compact} onClick={() => setCompact((c) => !c)}>
              {compact ? (language === 'ar' ? 'تفاصيل ▾' : 'More ▾') : (language === 'ar' ? 'إخفاء ▴' : 'Less ▴')}
            </button>
          )}
          <button
            type="button"
            className="map-legend-collapse"
            aria-expanded={!collapsed}
            aria-label={collapseLabel}
            title={collapseLabel}
            onClick={() => setCollapsed((c) => !c)}
          >
            {collapsed ? <FiChevronUp /> : <FiChevronDown />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          {legend.kind === 'bands' && bands.length > 0 && (
            <>
              <LegendStrip bands={bands} label={primaryLabel} />
              {secondaryBands.length > 0 && (
                <LegendStrip bands={secondaryBands} label={secondaryLabel} />
              )}
              <details className="map-legend-details">
                <summary>
                  {language === 'ar' ? 'عرض جميع الفواصل الدقيقة' : 'Show all exact intervals'}
                </summary>
                {primaryLabel && <strong className="map-legend-detail-label">{primaryLabel}</strong>}
                <LegendBandList bands={bands} />
                {secondaryBands.length > 0 && (
                  <>
                    {secondaryLabel && <strong className="map-legend-detail-label">{secondaryLabel}</strong>}
                    <LegendBandList bands={secondaryBands} />
                  </>
                )}
              </details>
            </>
          )}

          {legend.kind === 'image' && legend.imageUrl && (
            <div className="map-official-legend-image" dir="ltr">
              <img src={legend.imageUrl} alt={title} />
            </div>
          )}

          {legend.kind === 'wind' && (
            <div className="map-symbol-legend" dir="ltr">
              <svg viewBox="0 0 120 42" aria-hidden="true">
                <path d="M18 34 L83 8 M83 8 L108 11 M76 11 L99 17 M68 15 L88 21" />
              </svg>
              <span>{language === 'ar' ? 'اتجاه وسرعة الرياح' : 'Wind direction and speed'}</span>
            </div>
          )}

          {legend.kind === 'pressure' && (
            <div className="map-symbol-legend map-pressure-legend" dir="ltr">
              <span className="map-isobar-sample" />
              <b>1015 hPa</b>
            </div>
          )}

          {(extras ?? []).map((extra, idx) => {
            const extraUnit = language === 'ar' ? extra.legend.unitAr : extra.legend.unitEn;
            const extraHeading = `${extra.title}${extraUnit ? ` (${extraUnit})` : ''}`;
            if (extra.legend.kind === 'bands' && (extra.legend.bands?.length ?? 0) > 0) {
              return (
                <div className="map-legend-extra-block" key={`${extra.title}-${idx}`}>
                  <LegendStrip bands={extra.legend.bands ?? []} label={extraHeading} />
                  {(extra.legend.secondaryBands?.length ?? 0) > 0 && (
                    <LegendStrip
                      bands={extra.legend.secondaryBands ?? []}
                      label={language === 'ar' ? extra.legend.secondaryLabelAr : extra.legend.secondaryLabelEn}
                    />
                  )}
                </div>
              );
            }
            if (extra.legend.kind === 'pressure') {
              return (
                <div className="map-legend-extra-block" key={`${extra.title}-${idx}`}>
                  <strong className="map-legend-series-label">{extraHeading}</strong>
                  <div className="map-symbol-legend map-pressure-legend" dir="ltr">
                    <span className="map-isobar-sample" />
                    <b>1015 hPa</b>
                  </div>
                </div>
              );
            }
            if (extra.legend.kind === 'wind') {
              return (
                <div className="map-legend-extra-block" key={`${extra.title}-${idx}`}>
                  <strong className="map-legend-series-label">{extraHeading}</strong>
                  <div className="map-symbol-legend" dir="ltr">
                    <svg viewBox="0 0 120 42" aria-hidden="true">
                      <path d="M18 34 L83 8 M83 8 L108 11 M76 11 L99 17 M68 15 L88 21" />
                    </svg>
                    <span>{language === 'ar' ? 'اتجاه وسرعة الرياح' : 'Wind direction and speed'}</span>
                  </div>
                </div>
              );
            }
            return null;
          })}

          {legendNote && <small>{legendNote}</small>}
          {note && note !== legendNote && <small>{note}</small>}
        </>
      )}
    </section>
  );
};

const futureHours = [0, 6, 12, 24, 48, 72];
const isCompactMapViewport = () =>
  typeof window !== 'undefined'
  && window.matchMedia('(max-width: 780px), (hover: none) and (pointer: coarse)').matches;

// Just inside ±180°: MapLibre 5 throws on setMaxBounds with exactly ±180 (seen 1 Dec 2026).
const WORLD_BOUNDS: [[number, number], [number, number]] = [[-179.99, -84.9], [179.99, 84.9]];
/** Lowest zoom at which one world still fills the map width (flat map, 512-px world at z0). */
let globeActive = false;
/** Zoom at which the globe's diameter (≈ 512·2^z/π px) is ~80 % of the map's short side. */
function globeFitZoom(map?: { getContainer: () => HTMLElement; getCenter?: () => { lat: number } } | null) {
  const box = map?.getContainer();
  const side = Math.min(box?.clientWidth || 800, box?.clientHeight || 600);
  // MapLibre's globe shrinks by cos(latitude of the centre) at a given zoom; compensate so the
  // ball really fills ~88 % of the short side (measured 65 % on the PC at 2560 before).
  const lat = Math.min(60, Math.abs(map?.getCenter?.().lat ?? 25));
  const k = 1 / Math.cos((lat * Math.PI) / 180);
  return Math.min(3, Math.max(0.6, Math.log2((0.88 * k * side * Math.PI) / 512)));
}
function fitWorldZoom(map: { getContainer: () => HTMLElement; setMinZoom: (zoom: number) => unknown }) {
  if (globeActive) return;
  const width = map.getContainer().clientWidth || 512;
  map.setMinZoom(Math.max(0, Math.log2(width / 512)));
}
const webMercatorBounds: [number, number, number, number] = [-180, -85.051129, 180, 85.051129];

const firstBaseLabelLayer = (map: MapLibreMap) =>
  map.getStyle().layers?.find((layer) => layer.type === 'symbol' && !layer.id.startsWith('weather-'))?.id;

const toCyclonesGeoJson = (cyclones: TropicalCycloneFeature[]) => ({
  type: 'FeatureCollection' as const,
  features: cyclones.map((cyclone) => ({
    type: 'Feature' as const,
    id: cyclone.id,
    geometry: {
      type: 'Point' as const,
      coordinates: [cyclone.lon, cyclone.lat]
    },
    properties: {
      name: cyclone.name,
      severity: cyclone.severity ?? ''
    }
  }))
});

/** White arrow pointing north (SDF, so MapLibre can colour it). */
const createArrowIcon = () => {
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 48;
  const context = canvas.getContext('2d');
  if (!context) return new ImageData(1, 1);
  context.fillStyle = '#ffffff';
  context.beginPath();
  context.moveTo(24, 3);
  context.lineTo(38, 22);
  context.lineTo(28, 20);
  context.lineTo(28, 45);
  context.lineTo(20, 45);
  context.lineTo(20, 20);
  context.lineTo(10, 22);
  context.closePath();
  context.fill();
  return context.getImageData(0, 0, 48, 48);
};

const createMapIcon = (kind: 'pin' | 'cyclone') => {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  if (!context) return new ImageData(1, 1);
  context.clearRect(0, 0, 64, 64);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  if (kind === 'pin') {
    context.fillStyle = '#ffffff';
    context.strokeStyle = '#063a56';
    context.lineWidth = 4;
    context.beginPath();
    context.moveTo(32, 58);
    context.bezierCurveTo(26, 47, 15, 37, 15, 25);
    context.arc(32, 25, 17, Math.PI, 0);
    context.bezierCurveTo(49, 37, 38, 47, 32, 58);
    context.closePath();
    context.fill();
    context.stroke();
    context.fillStyle = '#20d6c7';
    context.beginPath();
    context.arc(32, 25, 7, 0, Math.PI * 2);
    context.fill();
  } else {
    context.strokeStyle = '#ffffff';
    context.lineWidth = 7;
    context.beginPath();
    context.arc(32, 32, 20, -2.7, 0.65);
    context.stroke();
    context.strokeStyle = '#ef4444';
    context.lineWidth = 7;
    context.beginPath();
    context.arc(32, 32, 11, 0.4, 3.75);
    context.stroke();
    context.fillStyle = '#ffffff';
    context.beginPath();
    context.arc(32, 32, 4, 0, Math.PI * 2);
    context.fill();
  }
  return context.getImageData(0, 0, 64, 64);
};

export default function WeatherMap({
  language,
  location,
  forecastSource,
  customBlendModels,
  onForecastSourceChange,
  onLocationSelect,
  onUseCurrentLocation,
  locating
}: Props) {
  const t = translations[language];
  const containerRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const aerosolShaderRef = useRef<GlobalFieldShaderLayer | null>(null);
  const weatherFieldShaderRef = useRef<GlobalFieldShaderLayer | null>(null);
  const lightningCapeShaderRef = useRef<GlobalFieldShaderLayer | null>(null);
  const prevShaderFieldRef = useRef<ShaderField | null>(null);
  const languageRef = useRef(language);
  const onLocationSelectRef = useRef(onLocationSelect);
  const readingAbortRef = useRef<AbortController | null>(null);
  const playTimerRef = useRef<number | null>(null);
  const gestureStartRef = useRef<{ x: number; y: number } | null>(null);
  const gestureMovedRef = useRef(false);
  const gestureResetTimerRef = useRef<number | null>(null);
  const [projection, setProjection] = useState<ProjectionMode>('flat');
  const [field, setField] = useState<WeatherMapField>('temperature');
  const [radarEnabled, setRadarEnabled] = useState(false);
  const [satelliteEnabled, setSatelliteEnabled] = useState(false);
  const [polarSatelliteEnabled, setPolarSatelliteEnabled] = useState(false);
  const [polarDate, setPolarDate] = useState('');
  const [satLiveDetailZoom, setSatLiveDetailZoom] = useState(false);
  const [aerosolEnabled, setAerosolEnabled] = useState(false);
  const [cyclonesEnabled, setCyclonesEnabled] = useState(false);
  const [lightningEnabled, setLightningEnabled] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [statusCollapsed, setStatusCollapsed] = useState(false);
  const [overlaysHidden, setOverlaysHidden] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cssFullscreen, setCssFullscreen] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [fieldLoading, setFieldLoading] = useState(false);
  const [shaderFailed, setShaderFailed] = useState(false);
  const [shaderFieldLoading, setShaderFieldLoading] = useState(false);
  const [forecastHourIndex, setForecastHourIndex] = useState(0);
  const [radarFrames, setRadarFrames] = useState<Array<{ host: string; path: string; time: number }>>([]);
  const [radarFrameIndex, setRadarFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [pendingLocation, setPendingLocation] = useState<Coordinates | null>(null);
  const [selectedFieldReading, setSelectedFieldReading] = useState<{ text: string } | null>(null);
  // Newest Meteosat-12 frame times (ISO), refreshed while a satellite-based layer is on.
  const [mtgTimes, setMtgTimes] = useState<{ geo?: string; dust?: string; lightning?: string }>({});
  // Whole-world satellite picture: newest frame of each geostationary satellite, and the
  // satellites inside the current view (named in the source card).
  const [satTimes, setSatTimes] = useState<SatTimes>({});
  const [viewSats, setViewSats] = useState<SatKey[]>(['mtg']);
  // Open-Meteo model grids loaded so far (one per model, loaded only when needed).
  const [grids, setGrids] = useState<GridState>({});
  // Whole-world ECMWF open-data forecast layers (manifest + precomputed pressure & wind vectors).
  const [cloudManifest, setCloudManifest] = useState<CloudManifest | null>(null);
  const [cloudManifestStatus, setCloudManifestStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [globalPressureData, setGlobalPressureData] = useState<{ run: string; key: string; frame: GlobalPressureFrame } | null>(null);
  const [globalPressureTracks, setGlobalPressureTracks] = useState<GlobalPressureTrack[]>([]);
  const [globalWindVectors, setGlobalWindVectors] = useState<{ run: string; key: string; vectors: GlobalWindVector[] } | null>(null);
  // Pressure animation: the exact forecast hour shown while playing (null = the step button).
  const [animHour, setAnimHour] = useState<number | null>(null);
  const selectedCoordinates = pendingLocation ?? location;
  const forecastHour = futureHours[forecastHourIndex];
  const pressureHour = field === 'pressure' && animHour !== null ? animHour : forecastHour;
  const isDefaultOrEcmwf = forecastSource === 'ecmwf' || !(forecastSource in GRID_MODELS);
  const isGlobalCapableField = field === 'temperature' || field === 'precipitation' || field === 'wind'
    || field === 'humidity' || field === 'pressure' || field === 'dust' || field === 'uv'
    || (field === 'clouds' && forecastHour > 0);
  const waitingForGlobalManifest = cloudManifestStatus === 'loading'
    && (isDefaultOrEcmwf || field === 'dust' || field === 'uv')
    && isGlobalCapableField;
  const waitingForGlobalCape = cloudManifestStatus === 'loading' && isDefaultOrEcmwf && lightningEnabled && forecastHour > 0;
  const globalFieldFrame = cloudManifest
    ? cloudFrameFor(cloudManifest, field === 'pressure' ? pressureHour : forecastHour)
    : undefined;
  const hasGlobalDust = field === 'dust' && !!globalFieldFrame?.gridC && !!globalFieldFrame?.hasDust;
  const hasGlobalUv = field === 'uv' && !!globalFieldFrame?.gridC && !!globalFieldFrame?.uvDay;
  const globalFieldFile = (() => {
    if (!globalFieldFrame) return undefined;
    if (field === 'clouds') return forecastHour > 0 ? globalFieldFrame.file : undefined;
    if (field === 'temperature') return globalFieldFrame.t2m;
    if (field === 'precipitation') return globalFieldFrame.rain;
    if (field === 'wind') return globalFieldFrame.wind;
    if (field === 'humidity') return globalFieldFrame.rh;
    if (field === 'pressure') return globalFieldFrame.msl;
    if (field === 'dust') return hasGlobalDust ? globalFieldFrame.gridC : undefined;
    if (field === 'uv') return hasGlobalUv ? globalFieldFrame.gridC : undefined;
    return undefined;
  })();
  const globalCloudBase = field === 'clouds' && forecastHour > 0 && cloudManifest
    ? cloudFrameFor(cloudManifest, forecastHour)
    : undefined;
  const useGlobalFieldDirect = (!!globalFieldFile && isDefaultOrEcmwf) || hasGlobalDust || hasGlobalUv;
  /** Fields the model buttons drive (when not served directly by global ECMWF static layers). */
  const gridField: GridField | null = !useGlobalFieldDirect && !waitingForGlobalManifest
    && (field === 'temperature' || field === 'precipitation' || field === 'wind'
      || field === 'humidity' || field === 'pressure' || (field === 'clouds' && forecastHour > 0))
    ? field
    : null;
  const fieldPlan = useMemo<FieldPlan | null>(
    () => gridField ? planField(gridField, gridField === 'pressure' ? pressureHour : forecastHour, forecastSource, grids) : null,
    [forecastHour, forecastSource, gridField, grids, pressureHour]
  );
  const useGlobalFieldFallback = !useGlobalFieldDirect
    && !!globalFieldFile
    && !!fieldPlan
    && (fieldPlan.type === 'unavailable' || (fieldPlan.type === 'dwd' && forecastSource !== 'icon'));
  const useGlobalField = useGlobalFieldDirect || useGlobalFieldFallback;
  const useGlobalPressure = useGlobalField && field === 'pressure' && !!globalFieldFrame?.msl;
  const useGlobalWind = useGlobalField && field === 'wind' && !!globalFieldFrame?.wind;
  const globalCapeFrame = cloudManifest && lightningEnabled && forecastHour > 0
    ? cloudFrameFor(cloudManifest, forecastHour)
    : undefined;
  const useGlobalCapeDirect = !!globalCapeFrame?.cape && isDefaultOrEcmwf;
  const capePlan = useMemo<FieldPlan | null>(
    () => lightningEnabled && forecastHour > 0 && !useGlobalCapeDirect && !waitingForGlobalCape
      ? planField('cape', forecastHour, forecastSource, grids)
      : null,
    [forecastHour, forecastSource, grids, lightningEnabled, useGlobalCapeDirect, waitingForGlobalCape]
  );
  const useGlobalCape = useGlobalCapeDirect
    || (!!globalCapeFrame?.cape && (!capePlan || capePlan.type === 'unavailable'));
  const shaderMainField: ShaderField | null =
    field === 'temperature'
    || field === 'precipitation'
    || field === 'wind'
    || field === 'humidity'
    || (field === 'clouds' && forecastHour > 0)
    || hasGlobalDust
    || hasGlobalUv
      ? field
      : null;
  const globalGridFile = useGlobalField && shaderMainField
    ? gridFileForField(globalFieldFrame, shaderMainField)
    : undefined;
  const useShaderField = !shaderFailed && !!globalGridFile && !!cloudManifest && !!shaderMainField;
  const useShaderCape = !shaderFailed && useGlobalCape && !!cloudManifest && !!globalCapeFrame?.gridB;
  /** Global static ECMWF layer, DWD tiles, or satellite observation for the field. */
  const tileRaster = useMemo<WeatherRasterLayer | null>(
    () => {
      if (field === 'none') return null;
      if (useGlobalField && globalFieldFrame && globalFieldFile && cloudManifest) {
        const coords = cloudImageCoordinates(cloudManifest);
        const notBlend = forecastSource === 'ecmwf';
        const commonGlobal = {
          attribution: 'ECMWF open data (CC-BY 4.0) · IFS 0.25°',
          gridVariable: undefined,
          gridModel: notBlend ? 'ecmwf' : undefined,
          maxZoom: 10,
          runTime: cloudManifest.run,
          supportsForecast: true,
          tileSize: 512,
          tileUrl: '',
          validTime: globalFieldFrame.valid
        };
        if (field === 'clouds') {
          return {
            ...commonGlobal,
            labelAr: 'توقع غطاء الغيوم · ECMWF · يغطي العالم كله',
            labelEn: 'Cloud-cover forecast · ECMWF · whole world',
            legend: cloudLegend,
            noteAr: 'هذا توقع من النموذج الأوروبي وليس رصدًا؛ دقته حوالي 25 كم. للغيوم الحقيقية الآن اختر «الآن»',
            noteEn: 'ECMWF model forecast, not an observation; about 25 km detail. Pick "Now" for real observed clouds',
            imageUrl: cloudFrameUrl(cloudManifest, globalFieldFrame),
            imageCoordinates: coords,
            opacity: 0.85,
            timeKind: 'instant'
          };
        }
        if (field === 'temperature') {
          return {
            ...commonGlobal,
            labelAr: 'حرارة على ارتفاع 2 م · ECMWF · يغطي العالم كله',
            labelEn: '2 m temperature · ECMWF · whole world',
            legend: temperatureLegend,
            noteAr: 'النموذج الأوروبي ECMWF (دقة ~25 كم) للعالم كله',
            noteEn: 'European ECMWF model (~25 km) covering the whole world',
            imageUrl: globalFileUrl(cloudManifest, globalFieldFile),
            imageCoordinates: coords,
            opacity: 0.78,
            timeKind: 'instant'
          };
        }
        if (field === 'precipitation') {
          const endMs = Date.parse(globalFieldFrame.valid);
          const windowStart = Number.isFinite(endMs)
            ? new Date(endMs - 6 * 3600000).toISOString()
            : undefined;
          return {
            ...commonGlobal,
            labelAr: 'مجموع المطر كل 6 ساعات · ECMWF · يغطي العالم كله',
            labelEn: '6-hour rain total · ECMWF · whole world',
            legend: precipitationLegend,
            noteAr: 'النموذج الأوروبي ECMWF (دقة ~25 كم) للعالم كله',
            noteEn: 'European ECMWF model (~25 km) covering the whole world',
            imageUrl: globalFileUrl(cloudManifest, globalFieldFile),
            imageCoordinates: coords,
            opacity: 0.72,
            timeKind: 'window6h',
            windowStart
          };
        }
        if (field === 'wind') {
          return {
            ...commonGlobal,
            labelAr: 'رياح على ارتفاع 10 م · ECMWF · يغطي العالم كله',
            labelEn: '10 m wind · ECMWF · whole world',
            legend: gridWindLegend,
            noteAr: 'النموذج الأوروبي ECMWF (دقة ~25 كم) للعالم كله',
            noteEn: 'European ECMWF model (~25 km) covering the whole world',
            imageUrl: globalFileUrl(cloudManifest, globalFieldFile),
            imageCoordinates: coords,
            opacity: 0.62,
            timeKind: 'instant'
          };
        }
        if (field === 'humidity') {
          return {
            ...commonGlobal,
            labelAr: 'الرطوبة النسبية على ارتفاع 2 م · ECMWF · يغطي العالم كله',
            labelEn: '2 m relative humidity · ECMWF · whole world',
            legend: humidityLegend,
            noteAr: 'النموذج الأوروبي ECMWF (دقة ~25 كم) للعالم كله',
            noteEn: 'European ECMWF model (~25 km) covering the whole world',
            imageUrl: globalFileUrl(cloudManifest, globalFieldFile),
            imageCoordinates: coords,
            opacity: 0.76,
            timeKind: 'instant'
          };
        }
        if (field === 'pressure') {
          return {
            ...commonGlobal,
            labelAr: 'الضغط عند سطح البحر ومسارات المنخفضات · ECMWF · يغطي العالم كله',
            labelEn: 'Sea-level pressure and low tracks · ECMWF · whole world',
            legend: {
              kind: 'pressure',
              unitAr: 'هكتوباسكال',
              unitEn: 'hPa',
              noteAr: 'خطوط تساوي الضغط كل 4 هكتوباسكال. L أحمر = منخفض، H أزرق = مرتفع. الخط المتقطع = مسار المركز خلال التوقع، والسهم = اتجاه حركته. اضغط ▶ لتشوف الحركة',
              noteEn: 'Isobars every 4 hPa. Red L = low, blue H = high. Dashed line = the centre\'s track; arrow = movement direction. Press ▶ to animate'
            },
            noteAr: 'النموذج الأوروبي ECMWF للعالم كله',
            noteEn: 'European ECMWF model covering the whole world',
            opacity: 0.95,
            timeKind: 'instant'
          };
        }
        if (field === 'dust' && hasGlobalDust) {
          return {
            ...commonGlobal,
            attribution: 'NOAA GEFS-Aerosols · 0.25° global',
            gridModel: undefined,
            labelAr: 'توقع الغبار العالمي · NOAA GEFS · دقة 0.25° (كل 3 ساعات)',
            labelEn: 'Global dust forecast · NOAA GEFS · 0.25° (3-hourly)',
            legend: globalDustLegend,
            noteAr: 'عمق بصري للغبار الصحراوي (AOD) للعالم كله كل 3 ساعات · لإجمالي الهباء الجوي (دخان وملوثات وغبار) فعّل «الغبار والهباء الجوي» في قسم الرصد',
            noteEn: 'Global desert dust optical depth (AOD) every 3 h · enable "Dust and aerosols" under Observations for global total aerosols (dust, smoke, haze)',
            opacity: 0.76,
            runTime: cloudManifest.gefsRun,
            timeKind: 'instant',
            validTime: globalFieldFrame.valid
          };
        }
        if (field === 'uv' && hasGlobalUv && globalFieldFrame.uvDay) {
          return {
            ...commonGlobal,
            attribution: 'DWD Open Data · UVI_Global_CL (0.25°)',
            gridModel: undefined,
            labelAr: 'الأرصاد الألمانية · أعلى مؤشر أشعة فوق بنفسجية باليوم · عالمي',
            labelEn: 'DWD · daily maximum UV index · global',
            legend: uvLegend,
            noteAr: 'أعلى قيمة في اليوم (وقت الظهر) بدقة 0.25° للعالم كله؛ تتغير مع اليوم لا مع الساعة',
            noteEn: 'Daily maximum UV index (around noon) at 0.25° globally; changes per day, not per hour',
            opacity: 0.72,
            runTime: undefined,
            timeKind: 'daily',
            validTime: `${globalFieldFrame.uvDay}T12:00:00Z`
          };
        }
      }
      if (waitingForGlobalManifest) return null;
      if (!fieldPlan) return weatherRasterForField(field, forecastHour, mtgTimes.dust);
      if (fieldPlan.type === 'dwd') return weatherRasterForField(field, forecastHour, mtgTimes.dust, fieldPlan.variant);
      return null;
    },
    [cloudManifest, field, fieldPlan, forecastHour, forecastSource, globalFieldFile, globalFieldFrame, hasGlobalDust, hasGlobalUv, mtgTimes.dust, useGlobalField, waitingForGlobalManifest]
  );
  /** Description of a grid-drawn field, shaped like a tile layer so legends and texts work the same. */
  const gridLayer = useMemo<WeatherRasterLayer | null>(() => {
    if (!gridField || !fieldPlan || (fieldPlan.type !== 'grid' && fieldPlan.type !== 'loading')) return null;
    const model = fieldPlan.model;
    const grid = fieldPlan.type === 'grid' ? fieldPlan.grid : undefined;
    const hour = gridField === 'pressure' ? pressureHour : forecastHour;
    const window = grid && gridField === 'precipitation' ? rainWindow(grid, hour) : null;
    const validTime = grid && fieldPlan.type === 'grid'
      ? `${grid.times[fieldPlan.t]}:00Z`
      : new Date(mapStepTime(Math.round(hour))).toISOString();
    const legend: MapLegend = gridField === 'pressure'
      ? {
        kind: 'pressure',
        unitAr: 'هكتوباسكال',
        unitEn: 'hPa',
        noteAr: 'خطوط تساوي الضغط كل 4 هكتوباسكال. L أحمر = منخفض، H أزرق = مرتفع. الخط المتقطع = مسار المركز خلال 72 ساعة (نقطة كل 6 ساعات)، والسهم = اتجاه حركته. اضغط ▶ لتشوف الحركة ساعة بساعة',
        noteEn: 'Isobars every 4 hPa. Red L = low, blue H = high. Dashed line = the centre\'s track over 72 h (a dot every 6 h); the arrow shows where it moves. Press ▶ to watch it hour by hour'
      }
      : gridLegends[gridField];
    const insetWorld = gridField === 'clouds' && !!globalCloudBase && model !== 'ecmwf';
    const noteAr = insetWorld
      ? `توقع وليس رصدًا: داخل الشرق الأوسط من ${GRID_MODELS[model].ar} (دقة ~150 كم)، وباقي العالم من ECMWF (دقة ~25 كم)`
      : gridField === 'clouds'
      ? 'توقع الغيوم للعالم كله غير متوفر الآن، لذلك المرسوم يغطي الشرق الأوسط فقط (توقع من النموذج وليس رصدًا، دقته حوالي 150 كم)'
      : gridField === 'pressure'
        ? 'مرسومة لمنطقة الشرق الأوسط (من ليبيا لإيران ومن اليمن لتركيا)'
        : gridField === 'temperature' || gridField === 'precipitation' || gridField === 'wind'
          ? `داخل الشرق الأوسط من ${GRID_MODELS[model].ar} (دقة ~150 كم)، وباقي العالم من الأرصاد الألمانية (ICON/AICON)`
          : 'دقة الشبكة حوالي 150 كم، ومرسومة لمنطقة الشرق الأوسط';
    const noteEn = insetWorld
      ? `Forecast, not an observation: the Middle East from ${GRID_MODELS[model].en} (~150 km), the rest of the world from ECMWF (~25 km)`
      : gridField === 'clouds'
      ? 'The whole-world cloud forecast is not available right now, so the map covers the Middle East only (a model forecast, not an observation; about 150 km detail)'
      : gridField === 'pressure'
        ? 'Drawn for the Middle East (Libya to Iran, Yemen to Turkey)'
        : gridField === 'temperature' || gridField === 'precipitation' || gridField === 'wind'
          ? `The Middle East from ${GRID_MODELS[model].en} (~150 km); the rest of the world from DWD (ICON/AICON)`
          : 'About 150 km grid detail, drawn for the Middle East';
    return {
      attribution: `Open-Meteo · ${GRID_MODELS[model].en}`,
      gridModel: model,
      labelAr: gridSourceLabel(gridField, model, 'ar') + (insetWorld ? ' · باقي العالم: ECMWF' : ''),
      labelEn: gridSourceLabel(gridField, model, 'en') + (insetWorld ? ' · rest of the world: ECMWF' : ''),
      legend,
      maxZoom: 10,
      noteAr,
      noteEn,
      opacity: gridField === 'clouds' ? 0.85 : gridField === 'wind' ? 0.55 : gridField === 'precipitation' ? 0.72 : 0.78,
      runTime: grid?.runTime,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: gridField === 'precipitation' ? 'window6h' : 'instant',
      validTime: window ? window.windowEnd : gridField === 'precipitation' ? undefined : validTime,
      windowStart: window?.windowStart
    };
  }, [fieldPlan, forecastHour, globalCloudBase, gridField, pressureHour]);
  const fieldRaster = tileRaster ?? gridLayer;
  /** Outside the Middle-East model grid the map was empty — a hard box at world zoom (PC review
   *  1 Dec 2026). Temperature, rain and wind fill the rest of the world from DWD's global model
   *  under the grid (the grid's 2° soft edge hides the hand-over). */
  const outsideRaster = useMemo(
    () => gridLayer && (gridField === 'temperature' || gridField === 'precipitation' || gridField === 'wind')
      ? weatherRasterForField(gridField, forecastHour, mtgTimes.dust)
      : null,
    [forecastHour, gridField, gridLayer, mtgTimes.dust]
  );
  const useGlobalAerosol = !shaderFailed && !!cloudManifest && !!globalFieldFrame?.gridC && !!globalFieldFrame?.hasAerosol;
  const currentAerosolRaster = useMemo(
    () => (useGlobalAerosol && cloudManifest && globalFieldFrame
      ? globalAerosolRaster(cloudManifest.gefsRun, globalFieldFrame.valid)
      : aerosolRaster(mtgTimes.dust)),
    [cloudManifest, globalFieldFrame, mtgTimes.dust, useGlobalAerosol]
  );
  const needsGeo = satelliteEnabled || (field === 'clouds' && forecastHour === 0);
  /** The five-satellite composite is needed: satellite picture or observed clouds at "Now". */
  const satCloudsNow = field === 'clouds' && forecastHour === 0;
  const needsSatTimes = satelliteEnabled || satCloudsNow;
  const needsDust = (aerosolEnabled && !useGlobalAerosol) || (field === 'dust' && !hasGlobalDust);
  const needsLightning = lightningEnabled && forecastHour === 0;

  useEffect(() => {
    languageRef.current = language;
    onLocationSelectRef.current = onLocationSelect;
  }, [language, onLocationSelect]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    let active = true;
    let map: MapLibreMap | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let mapHasLoaded = false;
    const mapContainer = containerRef.current;
    const onPointerDown = (event: PointerEvent) => {
      gestureStartRef.current = { x: event.clientX, y: event.clientY };
      gestureMovedRef.current = false;
      if (gestureResetTimerRef.current) window.clearTimeout(gestureResetTimerRef.current);
    };
    const onPointerMove = (event: PointerEvent) => {
      const start = gestureStartRef.current;
      if (!start) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
        gestureMovedRef.current = true;
      }
    };
    const onPointerEnd = () => {
      gestureStartRef.current = null;
      if (gestureResetTimerRef.current) window.clearTimeout(gestureResetTimerRef.current);
      gestureResetTimerRef.current = window.setTimeout(() => {
        gestureMovedRef.current = false;
      }, 450);
    };

    mapContainer.addEventListener('pointerdown', onPointerDown, { passive: true });
    mapContainer.addEventListener('pointermove', onPointerMove, { passive: true });
    mapContainer.addEventListener('pointerup', onPointerEnd, { passive: true });
    mapContainer.addEventListener('pointercancel', onPointerEnd, { passive: true });

    const initialize = async () => {
      try {
        const maplibregl = await import('maplibre-gl');
        if (!active || !containerRef.current) return;
        registerSatelliteProtocol(maplibregl);
        if (maplibregl.getRTLTextPluginStatus() === 'unavailable') {
          maplibregl.setRTLTextPlugin(
            'https://unpkg.com/@mapbox/mapbox-gl-rtl-text@0.3.0/dist/mapbox-gl-rtl-text.js',
            true
          ).catch(() => undefined);
        }
        map = new maplibregl.Map({
          container: containerRef.current,
          style: 'https://tiles.openfreemap.org/styles/liberty',
          center: [location.lon, location.lat],
          zoom: 5,
          // One world only: no repeated copies (two Irbid pins / two satellite discs) on wide screens.
          // (The world bounds and the minimum zoom are set once the map has a size — see the
          // projection effect.)
          renderWorldCopies: false,
          attributionControl: false,
          fadeDuration: isCompactMapViewport() ? 0 : 300,
          canvasContextAttributes: { antialias: !isCompactMapViewport() }
        });
        mapRef.current = map;
        // Test hook for the automated visual checks (only when the test harness sets it).
        if ((window as unknown as { __mapdebug?: boolean }).__mapdebug) {
          (window as unknown as { __map?: unknown }).__map = map;
        }
        resizeObserver = new ResizeObserver(() => {
          map?.resize();
          if (map) fitWorldZoom(map);
          // Globe zoomed out: keep the ball sized to the (new) box.
          if (map && globeActive && map.getZoom() < 3) {
            const fit = globeFitZoom(map);
            if (Math.abs(map.getZoom() - fit) > 0.15) map.jumpTo({ zoom: fit });
          }
        });
        resizeObserver.observe(containerRef.current);
        map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-left');
        map.addControl(
          new maplibregl.AttributionControl({
            compact: true,
            customAttribution: 'OpenFreeMap · OpenStreetMap'
          }),
          'bottom-right'
        );

        map.on('load', () => {
          if (!map) return;
          mapHasLoaded = true;
          // Keep the credits folded behind the (i) button so they never run under the legend.
          containerRef.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
          // GPU bicubic weather-field layers sit above satellite/dust and below city labels, radar, wind arrows & isobars.
          const labelBefore = firstBaseLabelLayer(map);
          const aerosolShader = new GlobalFieldShaderLayer({
            id: 'aerosol-field-shader',
            onFailed: () => setShaderFailed(true)
          });
          const fieldShader = new GlobalFieldShaderLayer({
            id: 'weather-field-shader',
            onFailed: () => setShaderFailed(true)
          });
          const capeShader = new GlobalFieldShaderLayer({
            id: 'lightning-cape-shader',
            onFailed: () => setShaderFailed(true)
          });
          aerosolShaderRef.current = aerosolShader;
          weatherFieldShaderRef.current = fieldShader;
          lightningCapeShaderRef.current = capeShader;
          map.addLayer(aerosolShader, labelBefore);
          map.addLayer(fieldShader, labelBefore);
          map.addLayer(capeShader, labelBefore);
          // Crisp coastline overlay above weather fields (below country borders & city labels)
          // so land/sea boundaries & islands stay clearly legible even under heavy precipitation.
          if (map.getSource('openmaptiles')) {
            const coastFilter = [
              'all',
              ['!=', ['get', 'brunnel'], 'tunnel'],
              ['!=', ['get', 'class'], 'river'],
              ['!=', ['get', 'class'], 'pond']
            ];
            map.addLayer({
              id: 'weather-coastline-halo',
              type: 'line',
              source: 'openmaptiles',
              'source-layer': 'water',
              filter: coastFilter as never,
              layout: { visibility: 'visible', 'line-join': 'round' },
              paint: {
                'line-color': '#ffffff',
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.22, 5, 0.36, 9, 0.42],
                'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.35, 5, 2.1, 9, 2.6]
              }
            }, labelBefore);
            map.addLayer({
              id: 'weather-coastline-outline',
              type: 'line',
              source: 'openmaptiles',
              'source-layer': 'water',
              filter: coastFilter as never,
              layout: { visibility: 'visible', 'line-join': 'round' },
              paint: {
                'line-color': '#13283c',
                'line-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.58, 5, 0.78, 9, 0.88],
                'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.68, 5, 1.05, 9, 1.4]
              }
            }, labelBefore);
          }
          const syncSatZoom = () => {
            if (!map) return;
            const live = map.getZoom() >= 3;
            setSatLiveDetailZoom((prev) => (prev === live ? prev : live));
          };
          map.on('zoomend', syncSatZoom);
          syncSatZoom();
          map.addImage('selected-pin-icon', createMapIcon('pin'), { pixelRatio: 2 });
          map.addImage('cyclone-map-icon', createMapIcon('cyclone'), { pixelRatio: 2 });
          map.addSource('selected-location', {
            type: 'geojson',
            data: {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [location.lon, location.lat] },
              properties: { reading: '' }
            }
          });
          map.addLayer({
            id: 'selected-location-symbol',
            type: 'symbol',
            source: 'selected-location',
            layout: {
              'icon-image': 'selected-pin-icon',
              'icon-size': 0.7,
              'icon-anchor': 'bottom',
              'icon-allow-overlap': true, 'icon-ignore-placement': true,
              'text-field': ['get', 'reading'],
              // OpenFreeMap only serves Noto Sans glyphs; the MapLibre default font 404s.
              'text-font': ['Noto Sans Regular'],
              'text-offset': [0, -3.35],
              'text-size': 13,
              'text-allow-overlap': true, 'text-ignore-placement': true
            },
            paint: {
              'text-color': '#ffffff',
              'text-halo-color': '#063a56',
              'text-halo-width': 3
            }
          });
          map.addSource('cyclones', {
            type: 'geojson',
            data: emptyFeatureCollection,
            attribution: 'GDACS'
          });
          map.addLayer({
            id: 'cyclones-layer',
            type: 'symbol',
            source: 'cyclones',
            layout: {
              visibility: 'none',
              'icon-image': 'cyclone-map-icon',
              'icon-size': 0.82,
              'icon-allow-overlap': true, 'icon-ignore-placement': true
            }
          });
          map.addLayer({
            id: 'cyclones-label',
            type: 'symbol',
            source: 'cyclones',
            layout: {
              visibility: 'none',
              'text-field': ['get', 'name'],
              // OpenFreeMap only serves Noto Sans glyphs; the MapLibre default font 404s.
              'text-font': ['Noto Sans Regular'],
              'text-offset': [0, 1.8],
              'text-size': 12
            },
            paint: {
              'text-color': '#ffffff',
              'text-halo-color': '#801d2c',
              'text-halo-width': 2
            }
          });

          map.addSource('pressure-centres', {
            type: 'geojson',
            data: emptyFeatureCollection,
            attribution: 'Open-Meteo'
          });
          map.addLayer({
            id: 'pressure-centres-label',
            type: 'symbol',
            source: 'pressure-centres',
            layout: {
              visibility: 'none',
              'text-field': ['get', 'label'],
              'text-size': 15,
              'text-allow-overlap': false,
              'text-ignore-placement': false,
              'text-padding': 4,
              'text-font': ['Noto Sans Bold']
            },
            paint: {
              'text-color': ['match', ['get', 'kind'], 'low', '#ff3b3b', '#2f7bff'],
              'text-halo-color': '#ffffff',
              'text-halo-width': 2
            }
          });

          // Model-grid overlays (model buttons): wind arrows, isobars, L/H tracks.
          map.addImage('grid-arrow-icon', createArrowIcon(), { pixelRatio: 2, sdf: true });
          map.addSource('grid-wind', { type: 'geojson', data: emptyFeatureCollection, attribution: 'Open-Meteo' });
          map.addLayer({
            id: 'grid-wind-arrows',
            type: 'symbol',
            source: 'grid-wind',
            layout: {
              visibility: 'none',
              'icon-image': 'grid-arrow-icon',
              'icon-size': ['interpolate', ['linear'], ['get', 'kn'], 0, 0.55, 20, 0.85, 50, 1.15],
              'icon-rotate': ['get', 'to'],
              'icon-rotation-alignment': 'map',
              'icon-allow-overlap': false,
              'icon-ignore-placement': false,
              'icon-padding': 6
            },
            paint: {
              'icon-color': windColourExpression as never,
              'icon-halo-color': '#0b2236',
              'icon-halo-width': 1.2
            }
          }, 'pressure-centres-label');
          map.addSource('isobars', { type: 'geojson', data: emptyFeatureCollection, attribution: 'Open-Meteo' });
          map.addLayer({
            id: 'isobars-casing',
            type: 'line',
            source: 'isobars',
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#33475b', 'line-width': 3.4, 'line-opacity': 0.55 }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'isobars-line',
            type: 'line',
            source: 'isobars',
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#ffffff', 'line-width': 1.7 }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'isobars-label',
            type: 'symbol',
            source: 'isobars',
            layout: {
              visibility: 'none',
              'symbol-placement': 'line',
              'symbol-spacing': 320,
              'text-field': ['to-string', ['get', 'hPa']],
              'text-font': ['Noto Sans Regular'],
              'text-size': 11,
              'text-keep-upright': true
            },
            paint: { 'text-color': '#1b2a3a', 'text-halo-color': '#ffffff', 'text-halo-width': 2.2 }
          }, 'pressure-centres-label');
          map.addSource('pressure-tracks', { type: 'geojson', data: emptyFeatureCollection, attribution: 'Open-Meteo' });
          map.addLayer({
            id: 'pressure-tracks-line',
            type: 'line',
            source: 'pressure-tracks',
            filter: ['==', ['geometry-type'], 'LineString'],
            layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': ['match', ['get', 'kind'], 'low', '#e0262b', '#2f6fe0'],
              'line-width': 2.6,
              'line-dasharray': [2, 1.4],
              'line-opacity': ['case', ['get', 'past'], 0.35, 0.95]
            }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'pressure-tracks-dots',
            type: 'circle',
            source: 'pressure-tracks',
            filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'role'], 'dot']],
            layout: { visibility: 'none' },
            paint: {
              'circle-radius': 4,
              'circle-color': ['match', ['get', 'kind'], 'low', '#e0262b', '#2f6fe0'],
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': 1.5,
              'circle-opacity': ['case', ['get', 'past'], 0.4, 1],
              'circle-stroke-opacity': ['case', ['get', 'past'], 0.4, 1]
            }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'pressure-tracks-labels',
            type: 'symbol',
            source: 'pressure-tracks',
            // Zoomed out (whole world, globe) the 12-hourly time labels piled up on top of the
            // L/H names (1 Dec 2026 preview): show them from the regional zoom only.
            minzoom: 3.6,
            filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'role'], 'dot'], ['has', 'label']],
            layout: {
              visibility: 'none',
              'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Regular'],
              'text-size': 11,
              'text-offset': [0, 1.15],
              'text-anchor': 'top',
              'text-optional': true
            },
            paint: {
              'text-color': ['match', ['get', 'kind'], 'low', '#8f1015', '#123f8f'],
              'text-halo-color': '#ffffff',
              'text-halo-width': 2,
              'text-opacity': ['case', ['get', 'past'], 0.45, 1]
            }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'pressure-tracks-arrow',
            type: 'symbol',
            source: 'pressure-tracks',
            filter: ['all', ['==', ['geometry-type'], 'Point'], ['==', ['get', 'role'], 'arrow']],
            layout: {
              visibility: 'none',
              'icon-image': 'grid-arrow-icon',
              'icon-size': 0.9,
              'icon-rotate': ['get', 'bearing'],
              'icon-rotation-alignment': 'map',
              'icon-allow-overlap': true, 'icon-ignore-placement': true
            },
            paint: {
              'icon-color': ['match', ['get', 'kind'], 'low', '#e0262b', '#2f6fe0'],
              'icon-halo-color': '#ffffff',
              'icon-halo-width': 1.5
            }
          }, 'pressure-centres-label');

          map.on('click', (event) => {
            if (gestureMovedRef.current) return;
            const nextLocation: Coordinates = {
              lat: event.lngLat.lat,
              lon: event.lngLat.lng,
              name: languageRef.current === 'ar' ? 'موقع من الخريطة' : 'Map location',
              source: 'coordinates'
            };
            setPendingLocation(nextLocation);
            setHintDismissed(true);
            setLayersOpen(false);
            setCreditsOpen(false);
            const source = map?.getSource('selected-location') as GeoJSONSource | undefined;
            source?.setData({
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [nextLocation.lon, nextLocation.lat] },
              properties: { reading: '' }
            });
          });
          map.on('dragstart', () => {
            setLayersOpen(false);
            setCreditsOpen(false);
          });
          setMapReady(true);
          setLoading(false);
          map.resize();
        });
        map.on('error', () => {
          if (!mapHasLoaded) {
            setError(t.mapUnavailable);
            setLoading(false);
          }
        });
      } catch (initError) {
        console.error('MAP_INIT', initError);
        setError(t.mapUnavailable);
        setLoading(false);
      }
    };

    initialize();
    return () => {
      active = false;
      readingAbortRef.current?.abort();
      if (gestureResetTimerRef.current) window.clearTimeout(gestureResetTimerRef.current);
      mapContainer.removeEventListener('pointerdown', onPointerDown);
      mapContainer.removeEventListener('pointermove', onPointerMove);
      mapContainer.removeEventListener('pointerup', onPointerEnd);
      mapContainer.removeEventListener('pointercancel', onPointerEnd);
      resizeObserver?.disconnect();
      aerosolShaderRef.current = null;
      weatherFieldShaderRef.current = null;
      lightningCapeShaderRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // The map instance is created once. Reactive data is updated in focused effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Coastline outline stays visible above weather layers (hidden on plain base map).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const vis = (field !== 'none' || radarEnabled || aerosolEnabled || lightningEnabled) ? 'visible' : 'none';
    ['weather-coastline-halo', 'weather-coastline-outline'].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
    });
  }, [aerosolEnabled, field, lightningEnabled, mapReady, radarEnabled]);

  // Resolve newest complete UTC day for NASA VIIRS NOAA-20 polar-orbiting imagery when toggled on.
  useEffect(() => {
    if (!polarSatelliteEnabled || polarDate) return;
    let cancelled = false;
    latestPolarDate()
      .then((dateStr) => { if (!cancelled) setPolarDate(dateStr); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [polarDate, polarSatelliteEnabled]);

  // DWD's map server can take 5–15 s per tile (measured 1 Dec 2026), so say the layer is
  // still loading instead of showing a bare map that looks broken.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const check = () => {
      const m = mapRef.current;
      if (!m) return;
      const loading = ['weather-field-source', 'weather-grid-source']
        .some((id) => {
          if (!m.getSource(id)) return false;
          if (id === 'weather-field-source' && tileRaster?.observedClouds && m.getSource('weather-clouds-world-source') && m.getZoom() < 3) {
            return false;
          }
          return !m.isSourceLoaded(id);
        });
      setFieldLoading((prev) => (prev === loading ? prev : loading));
    };
    check();
    map.on('sourcedata', check);
    map.on('idle', check);
    return () => { map.off('sourcedata', check); map.off('idle', check); };
  }, [mapReady, field, forecastHour, tileRaster, useShaderField]);

  // DWD tiles / hybrid observed clouds / whole-world ECMWF image for the selected field.
  const satWorldPicUrl = satWorldUrl(cloudManifest, 'picture');
  const satWorldCloudsUrl = satWorldUrl(cloudManifest, 'clouds');
  const observedCloudsTileUrl = tileRaster?.observedClouds && Object.keys(satTimes).length
    ? satelliteTileUrl(satTimes, 'clouds')
    : '';
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'weather-field-source';
    const layerId = 'weather-field-layer';
    const worldSourceId = 'weather-clouds-world-source';
    const worldLayerId = 'weather-clouds-world-layer';
    const raster = tileRaster;
    const clearWorldClouds = () => {
      if (map.getLayer(worldLayerId)) map.removeLayer(worldLayerId);
      if (map.getSource(worldSourceId)) map.removeSource(worldSourceId);
    };
    if (!raster || useShaderField) {
      clearWorldClouds();
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      return;
    }
    const beforeFieldLayer = map.getLayer('lightning-cape-shader')
      ? 'lightning-cape-shader'
      : firstBaseLabelLayer(map);
    const opacity = satelliteEnabled && field !== 'precipitation'
      ? Math.min(raster.opacity, field === 'clouds' ? 0.5 : 0.74)
      : raster.opacity;

    // Hybrid observed clouds at "Now": instant verified global 5-satellite WebP base for
    // globe / world zoom (z < 3), seamlessly upgraded by live 10-min Web Worker tiles from z >= 3.
    if (raster.observedClouds) {
      const hasWorldBase = !!satWorldCloudsUrl && !!cloudManifest;
      const shared = 1 - Math.sqrt(1 - opacity);
      if (hasWorldBase && cloudManifest) {
        const worldCoords = cloudImageCoordinates(cloudManifest);
        const existingWorld = map.getSource(worldSourceId) as unknown as {
          updateImage?: (opts: { url: string; coordinates: typeof worldCoords }) => void;
        } | undefined;
        const worldOpacityExpr = (
          observedCloudsTileUrl
            ? ['step', ['zoom'], opacity, 3, shared]
            : opacity
        ) as unknown as number;
        if (existingWorld && map.getLayer(worldLayerId) && typeof existingWorld.updateImage === 'function') {
          existingWorld.updateImage({ url: satWorldCloudsUrl, coordinates: worldCoords });
          map.setPaintProperty(worldLayerId, 'raster-opacity', worldOpacityExpr);
        } else {
          clearWorldClouds();
          map.addSource(worldSourceId, { type: 'image', url: satWorldCloudsUrl, coordinates: worldCoords });
          map.addLayer({
            id: worldLayerId,
            type: 'raster',
            source: worldSourceId,
            paint: { 'raster-opacity': worldOpacityExpr, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
          }, map.getLayer(layerId) ? layerId : beforeFieldLayer);
        }
      } else {
        clearWorldClouds();
      }
      const existing = map.getSource(sourceId) as RasterTileSource | undefined;
      const existingTiles = (existing as unknown as { tiles?: unknown } | undefined)?.tiles;
      const firstTile = Array.isArray(existingTiles) && typeof existingTiles[0] === 'string' ? existingTiles[0] : '';
      const liveMinZoom = hasWorldBase ? 3 : 0;
      const liveOpacity = hasWorldBase ? shared : opacity;
      if (observedCloudsTileUrl && existing && map.getLayer(layerId)
        && firstTile.startsWith('satmosaic://') && typeof existing.setTiles === 'function') {
        if (firstTile !== observedCloudsTileUrl) existing.setTiles([observedCloudsTileUrl]);
        map.setPaintProperty(layerId, 'raster-opacity', liveOpacity);
        map.setLayerZoomRange(layerId, liveMinZoom, 24);
        if (map.getLayer(worldLayerId)) map.moveLayer(worldLayerId, layerId);
        return;
      }
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      if (!observedCloudsTileUrl) return;
      map.addSource(sourceId, {
        type: 'raster',
        tiles: [observedCloudsTileUrl],
        tileSize: raster.tileSize,
        maxzoom: raster.maxZoom,
        bounds: webMercatorBounds,
        attribution: raster.attribution
      });
      map.addLayer({
        id: layerId,
        type: 'raster',
        source: sourceId,
        minzoom: liveMinZoom,
        paint: { 'raster-opacity': liveOpacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
      }, beforeFieldLayer);
      if (map.getLayer(worldLayerId)) map.moveLayer(worldLayerId, layerId);
      return;
    }

    clearWorldClouds();
    const existing = map.getSource(sourceId) as RasterTileSource | undefined;
    if (raster.imageUrl && raster.imageCoordinates) {
      const imageUpdater = existing as unknown as {
        updateImage?: (opts: { url: string; coordinates: [[number, number], [number, number], [number, number], [number, number]] }) => void;
      } | undefined;
      if (existing && map.getLayer(layerId) && typeof imageUpdater?.updateImage === 'function') {
        imageUpdater.updateImage({ url: raster.imageUrl, coordinates: raster.imageCoordinates });
        map.setPaintProperty(layerId, 'raster-opacity', opacity);
        return;
      }
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      map.addSource(sourceId, { type: 'image', url: raster.imageUrl, coordinates: raster.imageCoordinates });
      map.addLayer({
        id: layerId,
        type: 'raster',
        source: sourceId,
        paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
      }, beforeFieldLayer);
      return;
    }
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
    const tileUrl = raster.tileUrl;
    if (!tileUrl) return;
    map.addSource(sourceId, {
      type: 'raster',
      tiles: [tileUrl],
      tileSize: raster.tileSize,
      maxzoom: raster.maxZoom,
      bounds: webMercatorBounds,
      attribution: raster.attribution
    });
    map.addLayer({
      id: layerId,
      type: 'raster',
      source: sourceId,
      paint: {
        // Rain is transparent where it is dry, so it keeps full strength over the satellite;
        // full-cover fields are thinned so the clouds below still show.
        'raster-opacity': opacity,
        'raster-fade-duration': 0,
        'raster-resampling': 'linear'
      }
    }, beforeFieldLayer);
  }, [cloudManifest, field, tileRaster, mapReady, observedCloudsTileUrl, satWorldCloudsUrl, satelliteEnabled, useShaderField]);

  // Smooth GPU bicubic shader for global ECMWF weather fields (temp, rain, wind, humidity, forecast clouds).
  useEffect(() => {
    const shader = weatherFieldShaderRef.current;
    if (!mapReady || !shader) return;
    if (!useShaderField || !cloudManifest || !globalGridFile || !shaderMainField || !tileRaster) {
      shader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
      prevShaderFieldRef.current = null;
      setShaderFieldLoading(false);
      return;
    }
    const opacity = satelliteEnabled && field !== 'precipitation'
      ? Math.min(tileRaster.opacity, field === 'clouds' ? 0.5 : 0.74)
      : tileRaster.opacity;
    const imageKey = `${cloudManifest.run}:${globalGridFile}`;
    const cached = getCachedGlobalGridImage(cloudManifest, globalGridFile);
    let cancelled = false;

    const prefetchNext = () => {
      const nextHour = futureHours[(forecastHourIndex + 1) % futureHours.length];
      if (shaderMainField === 'clouds' && nextHour === 0) return;
      prefetchGlobalGridImage(cloudManifest, cloudFrameFor(cloudManifest, nextHour), shaderMainField);
    };

    if (cached) {
      shader.setState({ field: shaderMainField, image: cached, imageKey, opacity });
      prevShaderFieldRef.current = shaderMainField;
      setShaderFieldLoading(false);
      prefetchNext();
    } else {
      if (prevShaderFieldRef.current !== shaderMainField) {
        shader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
      }
      setShaderFieldLoading(true);
      loadGlobalGridImage(cloudManifest, globalGridFile)
        .then((image) => {
          if (cancelled) return;
          shader.setState({ field: shaderMainField, image, imageKey, opacity });
          prevShaderFieldRef.current = shaderMainField;
          setShaderFieldLoading(false);
          prefetchNext();
        })
        .catch(() => {
          if (cancelled) return;
          shader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
          setShaderFieldLoading(false);
          setShaderFailed(true);
        });
    }

    return () => { cancelled = true; };
  }, [cloudManifest, field, forecastHourIndex, globalGridFile, mapReady, satelliteEnabled, shaderMainField, tileRaster, useShaderField]);

  // Smooth GPU bicubic shader for global NOAA GEFS Total Aerosol Optical Depth ("Dust and aerosols").
  useEffect(() => {
    const shader = aerosolShaderRef.current;
    if (!mapReady || !shader) return;
    if (!aerosolEnabled || !useGlobalAerosol || !cloudManifest || !globalFieldFrame?.gridC) {
      shader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
      return;
    }
    const gridCFile = globalFieldFrame.gridC;
    const opacity = fieldRaster ? 0.62 : 0.78;
    const imageKey = `${cloudManifest.run}:${gridCFile}`;
    const cached = getCachedGlobalGridImage(cloudManifest, gridCFile);
    let cancelled = false;
    const prefetchNextAerosol = () => {
      const nextHour = futureHours[(forecastHourIndex + 1) % futureHours.length];
      prefetchGlobalGridImage(cloudManifest, cloudFrameFor(cloudManifest, nextHour), 'aerosol');
    };
    if (cached) {
      shader.setState({ field: 'aerosol', image: cached, imageKey, opacity });
      prefetchNextAerosol();
    } else {
      loadGlobalGridImage(cloudManifest, gridCFile)
        .then((image) => {
          if (cancelled) return;
          shader.setState({ field: 'aerosol', image, imageKey, opacity });
          prefetchNextAerosol();
        })
        .catch(() => {
          if (!cancelled) shader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
        });
    }
    return () => { cancelled = true; };
  }, [aerosolEnabled, cloudManifest, fieldRaster, forecastHourIndex, globalFieldFrame, mapReady, useGlobalAerosol]);

  // Whole-world ECMWF/GEFS/DWD/satellite manifest: loaded whenever any field, lightning, satellite, or aerosol is on,
  // refreshed every 15 minutes (published via GitHub Actions).
  useEffect(() => {
    if (field === 'none' && !lightningEnabled && !satelliteEnabled && !aerosolEnabled) return;
    let cancelled = false;
    const load = () => {
      if (document.visibilityState === 'hidden') return;
      loadCloudManifest()
        .then((manifest) => {
          if (cancelled) return;
          setCloudManifest((previous) => (previous?.run === manifest.run && previous.generated === manifest.generated ? previous : manifest));
          setCloudManifestStatus('ready');
        })
        .catch(() => {
          if (!cancelled) setCloudManifestStatus((prev) => (prev === 'ready' ? 'ready' : 'error'));
        });
    };
    load();
    const timer = window.setInterval(load, 15 * 60 * 1000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [aerosolEnabled, field, lightningEnabled, satelliteEnabled]);

  // Fetch global ECMWF pressure frame + tracks (+ prefetch next steps for zero-blink stepping/animation).
  useEffect(() => {
    if (!useGlobalPressure || !cloudManifest || !globalFieldFrame?.msl) return;
    let cancelled = false;
    const key = `${cloudManifest.run}:${globalFieldFrame.msl}`;
    loadGlobalPressureFrame(cloudManifest, globalFieldFrame)
      .then((frame) => {
        if (!cancelled && frame) setGlobalPressureData({ run: cloudManifest.run, key, frame });
      })
      .catch(() => undefined);
    loadGlobalPressureTracks(cloudManifest)
      .then((tracks) => {
        if (!cancelled) setGlobalPressureTracks(tracks);
      })
      .catch(() => undefined);
    // Warm the next 2 steps in the browser/memory cache so ▶ animation and step clicks feel instant.
    const nextOffsets = playing ? [3, 6, 9] : [6, 12];
    nextOffsets.forEach((delta) => {
      const nextHour = (pressureHour + delta) > 72 ? 0 : (pressureHour + delta);
      const nextFrame = cloudFrameFor(cloudManifest, nextHour);
      if (nextFrame?.msl && nextFrame.msl !== globalFieldFrame.msl) {
        loadGlobalPressureFrame(cloudManifest, nextFrame).catch(() => undefined);
      }
    });
    return () => { cancelled = true; };
  }, [cloudManifest, globalFieldFrame, playing, pressureHour, useGlobalPressure]);

  // Fetch global ECMWF wind arrow vectors when global wind is active.
  useEffect(() => {
    if (!useGlobalWind || !cloudManifest || !globalFieldFrame?.windVec) return;
    let cancelled = false;
    const key = `${cloudManifest.run}:${globalFieldFrame.windVec}`;
    loadGlobalWindVectors(cloudManifest, globalFieldFrame)
      .then((vectors) => {
        if (!cancelled) setGlobalWindVectors({ run: cloudManifest.run, key, vectors });
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [cloudManifest, globalFieldFrame, useGlobalWind]);

  // Rest of the world for a model-grid field (see outsideRaster).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'weather-outside-source';
    const layerId = 'weather-outside-layer';
    const url = outsideRaster?.tileUrl || '';
    const existing = map.getSource(sourceId) as RasterTileSource | undefined;
    const current = (existing as unknown as { tiles?: string[] } | undefined)?.tiles?.[0];
    if (url && existing && map.getLayer(layerId) && current === url) return;
    if (url && existing && map.getLayer(layerId) && typeof existing.setTiles === 'function') {
      existing.setTiles([url]);
      return;
    }
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
    if (!outsideRaster || !url) return;
    map.addSource(sourceId, {
      type: 'raster',
      tiles: [url],
      tileSize: outsideRaster.tileSize,
      maxzoom: outsideRaster.maxZoom,
      bounds: webMercatorBounds,
      attribution: outsideRaster.attribution
    });
    const opacity = satelliteEnabled && gridField !== 'precipitation' ? 0.74 : outsideRaster.opacity;
    map.addLayer({
      id: layerId,
      type: 'raster',
      source: sourceId,
      paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
    }, map.getLayer('weather-grid-layer') ? 'weather-grid-layer' : firstBaseLabelLayer(map));
    // Satellite, polar orbiter and dust stay underneath the field.
    ['polar-satellite-layer', 'satellite-world-layer', 'satellite-under-layer', 'satellite-layer', 'aerosol-layer'].forEach((id) => {
      if (map.getLayer(id)) map.moveLayer(id, layerId);
    });
  }, [gridField, mapReady, outsideRaster, satelliteEnabled]);

  // Model grid for the selected field (model buttons): colour image + wind arrows.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'weather-grid-source';
    const layerId = 'weather-grid-layer';
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
    const windSource = map.getSource('grid-wind') as GeoJSONSource | undefined;
    const plan = fieldPlan;
    const expectedWindKey = useGlobalWind && cloudManifest && globalFieldFrame?.windVec
      ? `${cloudManifest.run}:${globalFieldFrame.windVec}`
      : '';
    const activeGlobalWind = expectedWindKey && globalWindVectors && globalWindVectors.run === cloudManifest?.run
      ? globalWindVectors.vectors
      : null;
    const showGridWind = !useGlobalWind && plan?.type === 'grid' && gridField === 'wind';
    const showWind = !!activeGlobalWind || showGridWind;
    map.setLayoutProperty('grid-wind-arrows', 'visibility', showWind ? 'visible' : 'none');
    if (activeGlobalWind) {
      windSource?.setData({
        type: 'FeatureCollection',
        features: activeGlobalWind.map(([lon, lat, kn, to]) => ({
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [lon, lat] },
          properties: { kn, to }
        }))
      });
    } else if (showGridWind && plan?.type === 'grid') {
      const speed = plan.grid.values.wind_speed_10m[plan.t];
      const direction = plan.grid.values.wind_direction_10m[plan.t];
      windSource?.setData({
        type: 'FeatureCollection',
        features: plan.grid.lats.flatMap((lat, i) => plan.grid.lons.map((lon, j) => ({
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [lon, lat] },
          // `to` = where the wind blows (direction is where it comes from).
          properties: { kn: Math.round(speed[i][j]), to: (direction[i][j] + 180) % 360 }
        }))).filter((feature) => Number.isFinite(feature.properties.kn) && Number.isFinite(feature.properties.to))
      });
    } else {
      windSource?.setData(emptyFeatureCollection);
    }
    if (useGlobalField || !plan || plan.type !== 'grid' || !gridField || gridField === 'pressure' || !gridLayer) return;
    const { grid, t } = plan;
    const drawn = gridField === 'temperature'
      ? { field: grid.values.temperature_2m[t], stops: temperatureStops, discrete: true }
      : gridField === 'precipitation'
        ? { field: rainWindow(grid, forecastHour)?.field, stops: precipitationStops, discrete: true }
        : gridField === 'humidity'
          ? { field: grid.values.relative_humidity_2m[t], stops: humidityStops, discrete: true }
          : gridField === 'wind'
            ? { field: grid.values.wind_speed_10m[t], stops: windStops, discrete: true }
            : { field: grid.values.cloud_cover[t], stops: cloudStops, discrete: false };
    if (!drawn.field) return;
    const image = renderFieldImage(grid, drawn.field, drawn.stops, drawn.discrete);
    if (!image) return;
    const add = (img: { url: string; coordinates: typeof image.coordinates }) => {
      const m = mapRef.current;
      if (!m || m.getSource(sourceId)) return;
      m.addSource(sourceId, { type: 'image', url: img.url, coordinates: img.coordinates });
      m.addLayer({
        id: layerId,
        type: 'raster',
        source: sourceId,
        paint: {
          'raster-opacity': satelliteEnabled && gridField !== 'precipitation'
            ? Math.min(gridLayer.opacity, gridField === 'clouds' ? 0.5 : 0.74)
            : gridLayer.opacity,
          'raster-fade-duration': 0
        }
      }, m.getLayer('lightning-cape-shader') ? 'lightning-cape-shader' : firstBaseLabelLayer(m));
    };
    // Clouds from GFS/ICON/GEM/JMA: the model inside the Middle East, ECMWF for the rest of the world.
    if (gridField === 'clouds' && globalCloudBase && cloudManifest && plan.model !== 'ecmwf') {
      let cancelled = false;
      cloudsWithModelInset(cloudManifest, globalCloudBase, image, GRID_DOMAIN, EDGE_FADE)
        .then((composite) => { if (!cancelled) add(composite); })
        .catch(() => { if (!cancelled) add(image); });
      return () => { cancelled = true; };
    }
    add(image);
  }, [cloudManifest, fieldPlan, forecastHour, globalCloudBase, globalFieldFrame, globalWindVectors, gridField, gridLayer, mapReady, satelliteEnabled, useGlobalField, useGlobalWind]);

  // Load the model grids the current plans need (lazy: only the selected model, plus
  // ECMWF when it is the fallback).
  const neededModels = [fieldPlan, capePlan]
    .filter((plan): plan is Extract<FieldPlan, { type: 'loading' }> => plan?.type === 'loading')
    .map((plan) => plan.model);
  const neededKey = [...new Set(neededModels)].sort().join(',');
  useEffect(() => {
    if (!neededKey) return;
    let cancelled = false;
    neededKey.split(',').forEach((model) => {
      const key = model as GridModelKey;
      loadModelGrid(key)
        .then((grid) => { if (!cancelled) setGrids((previous) => ({ ...previous, [key]: grid })); })
        .catch(() => { if (!cancelled) setGrids((previous) => ({ ...previous, [key]: 'error' })); });
    });
    return () => { cancelled = true; };
  }, [neededKey]);

  // Newest Meteosat-12 frame: checked every 2 minutes while a satellite-based layer is on,
  // so a new 10-minute image (5 minutes for lightning) replaces the old one by itself.
  useEffect(() => {
    if (!needsGeo && !needsDust && !needsLightning) return;
    let cancelled = false;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      Promise.all([
        needsGeo ? latestMtgTime('mtg_fd:rgb_geocolour').catch(() => undefined) : Promise.resolve(undefined),
        needsDust ? latestMtgTime('mtg_fd:rgb_dust').catch(() => undefined) : Promise.resolve(undefined),
        needsLightning ? latestMtgTime('mtg_fd:li_afa').catch(() => undefined) : Promise.resolve(undefined)
      ]).then(([geo, dust, lightning]) => {
        if (cancelled) return;
        setMtgTimes((previous) => {
          const next = {
            geo: geo ?? previous.geo,
            dust: dust ?? previous.dust,
            lightning: lightning ?? previous.lightning
          };
          return next.geo === previous.geo && next.dust === previous.dust && next.lightning === previous.lightning
            ? previous
            : next;
        });
      });
    };
    check();
    const timer = window.setInterval(check, 120000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [needsDust, needsGeo, needsLightning]);

  // Model grids: refresh in the background when their 60-minute cache expires while the
  // map is open (tab visible); a failed model is retried on the same 5-minute check.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      setGrids((previous) => {
        const next: GridState = { ...previous };
        let changed = false;
        (Object.keys(previous) as GridModelKey[]).forEach((model) => {
          const state = previous[model];
          if (state === 'error') { delete next[model]; changed = true; return; }
          if (state && state.expiresAt < Date.now()) {
            loadModelGrid(model)
              .then((grid) => setGrids((current) => ({ ...current, [model]: grid })))
              .catch(() => undefined);
          }
        });
        return changed ? next : previous;
      });
    }, Math.min(300000, GRID_CACHE_TTL));
    return () => window.clearInterval(timer);
  }, []);

  // The point reading uses the same model the map draws for this field.
  const readingModel = useGlobalField
    ? GRID_MODELS.ecmwf.api
    : fieldPlan?.type === 'grid' || fieldPlan?.type === 'loading'
      ? GRID_MODELS[fieldPlan.model].api
      : field === 'clouds'
        ? GRID_MODELS[forecastSource in GRID_MODELS ? forecastSource as GridModelKey : 'ecmwf'].api
        : 'dwd';
  useEffect(() => {
    readingAbortRef.current?.abort();
    setSelectedFieldReading(null);
    if (!pendingLocation || field === 'none') return;
    const controller = new AbortController();
    readingAbortRef.current = controller;
    const timer = window.setTimeout(() => {
      fetchWeatherMapReading(
        pendingLocation,
        field,
        language,
        // Live Meteosat dust uses now; global GEFS dust follows the forecast step.
        field === 'dust' && !hasGlobalDust ? 0 : forecastHour,
        controller.signal,
        fieldRaster?.timeKind === 'instant' ? fieldRaster.validTime : undefined,
        readingModel
      )
        .then((point) => {
          if (!controller.signal.aborted && point) {
            setSelectedFieldReading({ text: point.label });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setSelectedFieldReading(null);
        });
    }, 280);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    field,
    fieldRaster?.timeKind,
    fieldRaster?.validTime,
    forecastHour,
    language,
    pendingLocation,
    readingModel
  ]);

  useEffect(() => {
    if (!mapReady) return;
    const map = mapRef.current;
    const source = map?.getSource('selected-location') as GeoJSONSource | undefined;
    source?.setData({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [selectedCoordinates.lon, selectedCoordinates.lat] },
      properties: { reading: selectedFieldReading?.text ?? '' }
    });
  }, [
    mapReady,
    selectedCoordinates.lat,
    selectedCoordinates.lon,
    selectedFieldReading?.text
  ]);

  // Base-map labels: one name in the page language (Arabic, else English, else the local name)
  // instead of the style's «Russia / Россия» pairs, which doubled every label and got clipped
  // at the globe's edge (preview QA 1 Dec 2026).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const labelField = ['coalesce', ['get', language === 'ar' ? 'name:ar' : 'name:en'], ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];
    (map.getStyle().layers || []).forEach((layer) => {
      if (layer.type !== 'symbol') return;
      const current = JSON.stringify((layer.layout as Record<string, unknown> | undefined)?.['text-field'] ?? '');
      if (!current.includes('name:latin') && !current.includes('name:nonlatin')) return;
      map.setLayoutProperty(layer.id, 'text-field', labelField);
    });
  }, [mapReady, language]);

  // Desktop: the open layers panel covers ~350 px on its side (Iraq/the east at a Levant zoom).
  // Pad the map on that side so the centre — Jordan — sits in the middle of the visible part.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const pad = layersOpen && !isCompactMapViewport()
      ? Math.min(356, Math.round((map.getContainer().clientWidth || 0) * 0.3))
      : 0;
    const rtl = (document.documentElement.dir || getComputedStyle(map.getContainer()).direction) === 'rtl';
    map.easeTo({ padding: { top: 0, bottom: 0, left: rtl ? 0 : pad, right: rtl ? pad : 0 }, duration: 300 });
  }, [layersOpen, mapReady]);

  useEffect(() => {
    if (!mapReady || pendingLocation) return;
    const map = mapRef.current;
    if (location.source === 'geolocation') {
      map?.flyTo({
        center: [location.lon, location.lat],
        zoom: Math.max(map.getZoom(), 7)
      });
    }
  }, [location.lat, location.lon, location.source, mapReady, pendingLocation]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    map.setProjection({ type: projection === 'globe' ? 'globe' : 'mercator' });
    // Flat map: the world can't shrink below the map width (no empty sides, no copies).
    // Globe: free zoom-out so the whole ball fits.
    globeActive = projection === 'globe';
    if (projection === 'globe') {
      map.setMaxBounds(null);
      map.setMinZoom(0);
      // Globe shown zoomed out (restored state, a layer toggle, any path — not just the button):
      // never leave a small ball; grow it to the map box (PC review 1 Dec 2026).
      const fit = globeFitZoom(map);
      if (map.getZoom() < fit - 0.05) map.easeTo({ zoom: fit, duration: 400 });
    } else {
      map.setMaxBounds(WORLD_BOUNDS);
      fitWorldZoom(map);
    }
  }, [mapReady, projection]);

  // Satellites inside the view, for the source card.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !needsSatTimes) return;
    const update = () => {
      const bounds = map.getBounds();
      // Globe zoomed out: the visible half is about ±90° around the centre; zoomed in, the
      // view bounds are exact.
      const globe = projection === 'globe' && map.getZoom() < 2.5;
      const centre = map.getCenter();
      // On the globe the visible half is about ±90° around the centre.
      const west = globe ? centre.lng - 90 : Math.max(-180, bounds.getWest());
      const east = globe ? centre.lng + 90 : Math.min(180, bounds.getEast());
      const south = globe ? -80 : Math.max(-85, bounds.getSouth());
      const north = globe ? 80 : Math.min(85, bounds.getNorth());
      const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
      const keys = east - west >= 359 ? satellitesInBox(-180, south, 180, north) : satellitesInBox(wrapLon(west), south, wrapLon(east), north);
      setViewSats((previous) => (previous.join() === keys.join() ? previous : keys));
    };
    update();
    map.on('moveend', update);
    return () => { map.off('moveend', update); };
  }, [mapReady, needsSatTimes, projection]);

  // Newest frame of every geostationary satellite, checked every 2 minutes while shown.
  useEffect(() => {
    if (!needsSatTimes) return;
    let cancelled = false;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      latestSatelliteTimes(mtgTimes.geo).then((times) => {
        if (cancelled) return;
        setSatTimes((previous) => (JSON.stringify(previous) === JSON.stringify(times) ? previous : times));
      }).catch(() => undefined);
    };
    check();
    const timer = window.setInterval(check, 120000);
    // A GOES frame with a missing tile: switch the whole layer to a complete older frame now.
    const stopListening = onSatelliteFrameIncomplete(check);
    return () => { cancelled = true; window.clearInterval(timer); stopListening(); };
  }, [mtgTimes.geo, needsSatTimes]);

  useEffect(() => {
    if (!mapReady || !radarEnabled || radarFrames.length) return;
    const controller = new AbortController();
    fetchRadarFrames(controller.signal)
      .then((frames) => {
        setRadarFrames(frames);
        setRadarFrameIndex(Math.max(0, frames.length - 1));
        setError('');
      })
      .catch(() => setError(language === 'ar' ? 'تعذر تحميل الرادار الآن' : 'Radar is unavailable'));
    return () => controller.abort();
  }, [language, mapReady, radarEnabled, radarFrames.length]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !radarFrames.length) return;
    const frame = radarFrames[radarFrameIndex];
    const sourceId = 'radar-source';
    const layerId = 'radar-layer';
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
    if (!radarEnabled) return;
    map.addSource(sourceId, {
      type: 'raster',
      tiles: [`${frame.host}${frame.path}/256/{z}/{x}/{y}/2/1_1.png`],
      tileSize: 256,
      maxzoom: 7,
      bounds: webMercatorBounds,
      attribution: 'RainViewer'
    });
    map.addLayer({
      id: layerId,
      type: 'raster',
      source: sourceId,
      paint: {
        'raster-opacity': 0.72,
        'raster-fade-duration': 0,
        'raster-resampling': 'linear'
      }
    }, firstBaseLabelLayer(map));
  }, [mapReady, radarEnabled, radarFrameIndex, radarFrames]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const beforeFieldAnchor = () => (
      map.getLayer('aerosol-field-shader') ? 'aerosol-field-shader'
      : map.getLayer('weather-clouds-world-layer') ? 'weather-clouds-world-layer'
      : map.getLayer('weather-field-layer') ? 'weather-field-layer'
      : map.getLayer('weather-outside-layer') ? 'weather-outside-layer'
      : map.getLayer('weather-grid-layer') ? 'weather-grid-layer'
      : map.getLayer('weather-field-shader') ? 'weather-field-shader'
      : firstBaseLabelLayer(map)
    );
    const fullCover = !!fieldRaster && field !== 'precipitation' && field !== 'clouds';
    const configureRaster = (
      enabled: boolean,
      sourceId: string,
      layerId: string,
      raster: ReturnType<typeof satelliteRaster>,
      belowField = false,
      minzoom = 0,
      opacityOverride?: number
    ) => {
      // A full-cover field (temperature, wind, humidity, UV, pressure…) over a night satellite
      // image turned muddy and unreadable (1 Dec 2026, satellite + temperature): the image
      // under such a field steps back further.
      const opacity = opacityOverride ?? (belowField && fieldRaster ? Math.min(raster.opacity, fullCover ? 0.42 : 0.6) : raster.opacity);
      const existing = map.getSource(sourceId) as RasterTileSource | undefined;
      const beforeId = belowField ? beforeFieldAnchor() : firstBaseLabelLayer(map);
      // Same layer, newer image (a satellite published a new frame): swap the tiles in place so
      // the old picture stays on screen until the new tiles arrive, instead of blanking the map.
      if (enabled && raster.tileUrl && existing && map.getLayer(layerId) && typeof existing.setTiles === 'function') {
        const current = (existing as unknown as { tiles?: string[] }).tiles?.[0];
        if (current !== raster.tileUrl) existing.setTiles([raster.tileUrl]);
        map.setPaintProperty(layerId, 'raster-opacity', opacity);
        map.setLayerZoomRange(layerId, minzoom, 24);
        if (beforeId && beforeId !== layerId) map.moveLayer(layerId, beforeId);
        return;
      }
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      if (!enabled || !raster.tileUrl) return;
      map.addSource(sourceId, {
        type: 'raster',
        tiles: [raster.tileUrl],
        tileSize: raster.tileSize,
        maxzoom: raster.maxZoom,
        bounds: webMercatorBounds,
        attribution: raster.attribution
      });
      map.addLayer({
        id: layerId,
        type: 'raster',
        source: sourceId,
        minzoom,
        paint: {
          // Under a weather field the satellite steps back so the field stays readable.
          'raster-opacity': opacity,
          'raster-fade-duration': 0,
          'raster-resampling': 'linear'
        }
      }, beforeId);
    };

    // 1. Optional NASA VIIRS NOAA-20 daily polar satellite (sits beneath geostationary satellites
    // so both poles > 74° appear seamlessly alongside the 5 geostationary satellites).
    configureRaster(
      polarSatelliteEnabled,
      'polar-satellite-source',
      'polar-satellite-layer',
      polarSatelliteRaster(polarDate),
      true
    );

    // 2. Hybrid 5-satellite geostationary picture:
    //    - Instant pre-composited verified global mosaic (`satellite-world-layer`) at globe/world zoom (z < 3)
    //    - Live 10-min Web Worker tiles (`satellite-layer`, minzoom 3) layered seamlessly at regional/local zoom
    const sat = satelliteRaster(satTimes);
    const satTargetOpacity = fieldRaster ? Math.min(sat.opacity, fullCover ? 0.42 : 0.6) : sat.opacity;
    const satSharedOpacity = 1 - Math.sqrt(1 - satTargetOpacity);
    const hasSatWorld = satelliteEnabled && !!satWorldPicUrl && !!cloudManifest;

    const worldSourceId = 'satellite-world-source';
    const worldLayerId = 'satellite-world-layer';
    if (hasSatWorld && cloudManifest) {
      const worldCoords = cloudImageCoordinates(cloudManifest);
      const worldOpacityExpr = (
        sat.tileUrl
          ? ['step', ['zoom'], satTargetOpacity, 3, satSharedOpacity]
          : satTargetOpacity
      ) as unknown as number;
      const existingWorld = map.getSource(worldSourceId) as unknown as {
        updateImage?: (opts: { url: string; coordinates: typeof worldCoords }) => void;
      } | undefined;
      if (existingWorld && map.getLayer(worldLayerId) && typeof existingWorld.updateImage === 'function') {
        existingWorld.updateImage({ url: satWorldPicUrl, coordinates: worldCoords });
        map.setPaintProperty(worldLayerId, 'raster-opacity', worldOpacityExpr);
      } else {
        if (map.getLayer(worldLayerId)) map.removeLayer(worldLayerId);
        if (map.getSource(worldSourceId)) map.removeSource(worldSourceId);
        map.addSource(worldSourceId, { type: 'image', url: satWorldPicUrl, coordinates: worldCoords });
        map.addLayer({
          id: worldLayerId,
          type: 'raster',
          source: worldSourceId,
          paint: { 'raster-opacity': worldOpacityExpr, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
        }, beforeFieldAnchor());
      }
      const anchor = beforeFieldAnchor();
      if (anchor && anchor !== worldLayerId) map.moveLayer(worldLayerId, anchor);
    } else {
      if (map.getLayer(worldLayerId)) map.removeLayer(worldLayerId);
      if (map.getSource(worldSourceId)) map.removeSource(worldSourceId);
    }

    configureRaster(
      satelliteEnabled,
      'satellite-source',
      'satellite-layer',
      sat,
      true,
      hasSatWorld ? 3 : 0,
      hasSatWorld ? satSharedOpacity : satTargetOpacity
    );

    // 3. Fallback Meteosat-12 Dust RGB only when global GEFS total aerosol shader is unavailable.
    configureRaster(
      aerosolEnabled && !useGlobalAerosol,
      'aerosol-source',
      'aerosol-layer',
      currentAerosolRaster,
      true
    );

    // Clean up legacy zoom-2 live under-layer when pre-composited global mosaic is present.
    const underSource = 'satellite-under-source';
    const underLayer = 'satellite-under-layer';
    const mainLayer = map.getLayer('satellite-layer');
    if (satelliteEnabled && sat.tileUrl && mainLayer && !hasSatWorld) {
      const opacityExpr = ['step', ['zoom'], satTargetOpacity, 3, satSharedOpacity] as unknown as number;
      map.setPaintProperty('satellite-layer', 'raster-opacity', opacityExpr);
      const under = map.getSource(underSource) as RasterTileSource | undefined;
      if (under && map.getLayer(underLayer) && typeof under.setTiles === 'function') {
        const current = (under as unknown as { tiles?: string[] }).tiles?.[0];
        if (current !== sat.tileUrl) under.setTiles([sat.tileUrl]);
        map.setPaintProperty(underLayer, 'raster-opacity', satSharedOpacity);
      } else {
        if (map.getLayer(underLayer)) map.removeLayer(underLayer);
        if (map.getSource(underSource)) map.removeSource(underSource);
        map.addSource(underSource, {
          type: 'raster',
          tiles: [sat.tileUrl],
          tileSize: sat.tileSize,
          maxzoom: 2,
          bounds: webMercatorBounds
        });
        map.addLayer({
          id: underLayer,
          type: 'raster',
          source: underSource,
          minzoom: 3,
          paint: { 'raster-opacity': satSharedOpacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
        }, 'satellite-layer');
      }
      if (map.getLayer(underLayer)) map.moveLayer(underLayer, 'satellite-layer');
    } else {
      if (map.getLayer(underLayer)) map.removeLayer(underLayer);
      if (map.getSource(underSource)) map.removeSource(underSource);
    }

    // Keep deterministic Z-order beneath weather fields: polar -> satWorld -> satLive -> aerosol.
    const orderedUnder = ['polar-satellite-layer', 'satellite-world-layer', 'satellite-under-layer', 'satellite-layer', 'aerosol-layer'];
    const fieldTop = beforeFieldAnchor();
    orderedUnder.forEach((id) => {
      if (map.getLayer(id) && fieldTop && id !== fieldTop) {
        map.moveLayer(id, fieldTop);
      }
    });
  }, [aerosolEnabled, cloudManifest, currentAerosolRaster, field, fieldRaster, fieldPlan, mapReady, mtgTimes.geo, polarDate, polarSatelliteEnabled, satTimes, satWorldPicUrl, satelliteEnabled, useGlobalAerosol, useShaderField]);

  // Lightning and thunderstorms: observed flashes (EUMETSAT MTG-LI) for "Now",
  // thunderstorm potential (GPU smooth ECMWF MUCAPE shader, static fallback, or Open-Meteo CAPE grid) for forecast steps.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const capeShader = lightningCapeShaderRef.current;
    const sourceId = 'lightning-source';
    const layerId = 'lightning-layer';
    const clearCapeShader = () => {
      capeShader?.setState({ field: null, image: null, imageKey: '', opacity: 0 });
    };
    if (!lightningEnabled) {
      clearCapeShader();
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      return;
    }
    if (forecastHour === 0) {
      clearCapeShader();
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      const raster = lightningRaster(mtgTimes.lightning);
      if (!raster.tileUrl) return;
      map.addSource(sourceId, {
        type: 'raster',
        tiles: [raster.tileUrl],
        tileSize: raster.tileSize,
        maxzoom: raster.maxZoom,
        bounds: webMercatorBounds,
        attribution: raster.attribution
      });
      map.addLayer({
        id: layerId,
        type: 'raster',
        source: sourceId,
        paint: { 'raster-opacity': raster.opacity, 'raster-fade-duration': 0, 'raster-resampling': 'nearest' }
      }, firstBaseLabelLayer(map));
      // A new 5-minute flash frame arrives through mtgTimes.lightning (checked every 2 minutes).
      return;
    }
    const setImage = (url: string, coordinates: [[number, number], [number, number], [number, number], [number, number]]) => {
      const existing = map.getSource(sourceId) as unknown as {
        updateImage?: (opts: { url: string; coordinates: [[number, number], [number, number], [number, number], [number, number]] }) => void;
      } | undefined;
      if (existing && map.getLayer(layerId) && typeof existing.updateImage === 'function') {
        existing.updateImage({ url, coordinates });
        return;
      }
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      map.addSource(sourceId, { type: 'image', url, coordinates });
      map.addLayer({
        id: layerId,
        type: 'raster',
        source: sourceId,
        paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0 }
      }, firstBaseLabelLayer(map));
    };
    if (useShaderCape && capeShader && cloudManifest && globalCapeFrame?.gridB) {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      const gridBFile = globalCapeFrame.gridB;
      const imageKey = `${cloudManifest.run}:${gridBFile}`;
      const cached = getCachedGlobalGridImage(cloudManifest, gridBFile);
      let cancelled = false;
      const prefetchNextCape = () => {
        const nextHour = futureHours[(forecastHourIndex + 1) % futureHours.length];
        if (nextHour > 0) {
          prefetchGlobalGridImage(cloudManifest, cloudFrameFor(cloudManifest, nextHour), 'cape');
        }
      };
      if (cached) {
        capeShader.setState({ field: 'cape', image: cached, imageKey, opacity: 0.85 });
        prefetchNextCape();
      } else {
        loadGlobalGridImage(cloudManifest, gridBFile)
          .then((image) => {
            if (cancelled) return;
            capeShader.setState({ field: 'cape', image, imageKey, opacity: 0.85 });
            prefetchNextCape();
          })
          .catch(() => {
            if (cancelled) return;
            clearCapeShader();
            if (globalCapeFrame.cape) {
              setImage(globalFileUrl(cloudManifest, globalCapeFrame.cape), cloudImageCoordinates(cloudManifest));
            }
          });
      }
      return () => { cancelled = true; };
    }
    clearCapeShader();
    if (useGlobalCape && cloudManifest && globalCapeFrame?.cape) {
      setImage(globalFileUrl(cloudManifest, globalCapeFrame.cape), cloudImageCoordinates(cloudManifest));
      return;
    }
    if (capePlan?.type !== 'grid') {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      return;
    }
    const image = renderFieldImage(capePlan.grid, capePlan.grid.values.cape[capePlan.t], capeStops);
    if (!image) return;
    setImage(image.url, image.coordinates);
  }, [capePlan, cloudManifest, forecastHour, forecastHourIndex, globalCapeFrame, lightningEnabled, mapReady, mtgTimes.lightning, useGlobalCape, useShaderCape]);

  // Pressure: global ECMWF precomputed isobars/centres/tracks, or regional Open-Meteo model grid.
  const pressureGrid = !useGlobalPressure && fieldPlan?.type === 'grid' && gridField === 'pressure' ? fieldPlan.grid : null;
  const pressureT = !useGlobalPressure && fieldPlan?.type === 'grid' && gridField === 'pressure' ? fieldPlan.t : -1;
  const pressureTracks = useMemo<PressureTrack[]>(() => {
    if (!pressureGrid) return [];
    const now = pressureGrid.times.findIndex((time) => time.startsWith(new Date().toISOString().slice(0, 13)));
    const start = Math.max(0, now);
    return buildTracks(pressureGrid, start, start + 72);
  }, [pressureGrid]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const expectedMslKey = useGlobalPressure && cloudManifest && globalFieldFrame?.msl
      ? `${cloudManifest.run}:${globalFieldFrame.msl}`
      : '';
    const activeGlobalMsl = expectedMslKey && globalPressureData && globalPressureData.run === cloudManifest?.run
      ? globalPressureData.frame
      : null;
    const showGlobal = useGlobalPressure && !!activeGlobalMsl && !!globalFieldFrame;
    const showGrid = !useGlobalPressure && !!pressureGrid && pressureT >= 0;
    const show = showGlobal || showGrid;
    ['isobars-casing', 'isobars-line', 'isobars-label', 'pressure-centres-label',
      'pressure-tracks-line', 'pressure-tracks-dots', 'pressure-tracks-labels', 'pressure-tracks-arrow']
      .forEach((id) => map.setLayoutProperty(id, 'visibility', show ? 'visible' : 'none'));
    if (!show) return;
    const locale = language === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB';
    const when = (iso: string) => new Intl.DateTimeFormat(locale, { weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

    if (showGlobal && activeGlobalMsl && globalFieldFrame) {
      const currentStep = globalFieldFrame.step;
      (map.getSource('isobars') as GeoJSONSource | undefined)?.setData(activeGlobalMsl.isobars as never);
      (map.getSource('pressure-centres') as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: activeGlobalMsl.centres.map((centre) => {
          const track = globalPressureTracks.find((candidate) => {
            const point = candidate.points.find((pt) => pt.step === currentStep);
            return candidate.kind === centre.kind && point && Math.hypot(point.lat - centre.lat, point.lon - centre.lon) < 2.5;
          });
          const later = track?.points.find((pt) => pt.step >= currentStep + 6 && pt.step <= currentStep + 9);
          const change = later ? later.hPa - centre.hPa : 0;
          const trend = !later || Math.abs(change) < 1
            ? ''
            : centre.kind === 'low'
              ? (change < 0 ? (language === 'ar' ? ' · يتعمّق' : ' · deepening') : (language === 'ar' ? ' · يضعف' : ' · filling'))
              : (change > 0 ? (language === 'ar' ? ' · يقوى' : ' · building') : (language === 'ar' ? ' · يضعف' : ' · weakening'));
          return {
            type: 'Feature' as const,
            geometry: { type: 'Point' as const, coordinates: [centre.lon, centre.lat] },
            properties: {
              kind: centre.kind,
              label: `${centre.kind === 'low' ? (language === 'ar' ? 'منخفض L' : 'L') : (language === 'ar' ? 'مرتفع H' : 'H')}\n${centre.hPa}${trend}`
            }
          };
        })
      });
      const features: Array<Record<string, unknown>> = [];
      globalPressureTracks.forEach((track) => {
        const past = track.points.filter((point) => point.step <= currentStep);
        const future = track.points.filter((point) => point.step >= currentStep);
        if (past.length >= 2) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: past.map((p) => [p.lon, p.lat]) }, properties: { kind: track.kind, past: true } });
        if (future.length >= 2) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: future.map((p) => [p.lon, p.lat]) }, properties: { kind: track.kind, past: false } });
        track.points.forEach((point, index) => {
          const first = index === 0;
          if (point.step % 6 !== 0 && !first) return;
          features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
            properties: {
              kind: track.kind,
              role: 'dot',
              past: point.step < currentStep,
              ...(point.step % 12 === 0 || first ? { label: `${when(point.time)} · ${point.hPa}` } : {})
            }
          });
        });
        const last = track.points[track.points.length - 1];
        const before = track.points[Math.max(0, track.points.length - 2)];
        if (last && before && last !== before) {
          features.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [last.lon, last.lat] },
            properties: { kind: track.kind, role: 'arrow', bearing: bearing(before, last), past: false }
          });
        }
      });
      (map.getSource('pressure-tracks') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features } as never);
      return;
    }

    if (!pressureGrid) return;
    (map.getSource('isobars') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: isobarFeatures(pressureGrid, pressureT)
    });
    // Centres now, with the trend over the next 6 hours from their track.
    const centres = findCentres(pressureGrid, pressureT);
    (map.getSource('pressure-centres') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: centres.map((centre) => {
        const track = pressureTracks.find((candidate) => {
          const point = trackPointAt(candidate, pressureT);
          return candidate.kind === centre.kind && point && Math.hypot(point.lat - centre.lat, point.lon - centre.lon) < 1.6;
        });
        const later = track ? trackPointAt(track, pressureT + 6) : undefined;
        const change = later ? later.hPa - centre.hPa : 0;
        const trend = !later || Math.abs(change) < 1
          ? ''
          : centre.kind === 'low'
            ? (change < 0 ? (language === 'ar' ? ' · يتعمّق' : ' · deepening') : (language === 'ar' ? ' · يضعف' : ' · filling'))
            : (change > 0 ? (language === 'ar' ? ' · يقوى' : ' · building') : (language === 'ar' ? ' · يضعف' : ' · weakening'));
        return {
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: [centre.lon, centre.lat] },
          properties: {
            kind: centre.kind,
            label: `${centre.kind === 'low' ? (language === 'ar' ? 'منخفض L' : 'L') : (language === 'ar' ? 'مرتفع H' : 'H')}\n${centre.hPa}${trend}`
          }
        };
      })
    });
    // Tracks: dashed line (faded behind the current hour), a dot every 6 h with a
    // local-time label every 12 h, and an arrow at the end showing where it goes.
    const features: Array<Record<string, unknown>> = [];
    pressureTracks.forEach((track) => {
      const past = track.points.filter((point) => point.t <= pressureT);
      const future = track.points.filter((point) => point.t >= pressureT);
      if (past.length >= 2) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: past.map((p) => [p.lon, p.lat]) }, properties: { kind: track.kind, past: true } });
      if (future.length >= 2) features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: future.map((p) => [p.lon, p.lat]) }, properties: { kind: track.kind, past: false } });
      track.points.forEach((point, index) => {
        const hourUtc = new Date(point.time).getUTCHours();
        const first = index === 0;
        if (hourUtc % 6 !== 0 && !first) return;
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
          properties: {
            kind: track.kind,
            role: 'dot',
            past: point.t < pressureT,
            ...(hourUtc % 12 === 0 || first ? { label: `${when(point.time)} · ${point.hPa}` } : {})
          }
        });
      });
      const last = track.points[track.points.length - 1];
      const before = track.points[Math.max(0, track.points.length - 4)];
      if (last && before && last !== before) {
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [last.lon, last.lat] },
          properties: { kind: track.kind, role: 'arrow', bearing: bearing(before, last), past: false }
        });
      }
    });
    (map.getSource('pressure-tracks') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features } as never);
  }, [cloudManifest, globalFieldFrame, globalPressureData, globalPressureTracks, language, mapReady, pressureGrid, pressureT, pressureTracks, useGlobalPressure]);

  // A new field, step or overlay starts clean; old tile errors must not linger.
  useEffect(() => { setError(''); }, [field, forecastHour, satelliteEnabled, lightningEnabled]);

  // Surface tile failures instead of silently showing an empty/stale map.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const onError = (event: { sourceId?: string; error?: { name?: string; message?: string } }) => {
      const aborted = event.error?.name === 'AbortError' || /abort/i.test(event.error?.message ?? '');
      if (!aborted && event.sourceId && /weather-field|weather-grid|satellite|aerosol|radar|lightning/.test(event.sourceId)
        && mapRef.current?.getSource(event.sourceId)) {
        setError(language === 'ar' ? 'تعذر تحميل جزء من طبقة الطقس لهذا الوقت' : 'Part of the weather layer failed for this time');
      }
    };
    map.on('error', onError);
    return () => { map.off('error', onError); };
  }, [language, mapReady]);

  useEffect(() => {
    if (!mapReady || !cyclonesEnabled) return;
    const controller = new AbortController();
    fetchActiveCyclones(controller.signal)
      .then((cyclones) => {
        const map = mapRef.current;
        const source = map?.getSource('cyclones') as GeoJSONSource | undefined;
        source?.setData(toCyclonesGeoJson(cyclones));
        map?.setLayoutProperty('cyclones-layer', 'visibility', 'visible');
        map?.setLayoutProperty('cyclones-label', 'visibility', 'visible');
        setError('');
      })
      .catch(() => setError(language === 'ar' ? 'تعذر تحديث الأعاصير الآن' : 'Cyclone data is unavailable'));
    return () => controller.abort();
  }, [cyclonesEnabled, language, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || cyclonesEnabled) return;
    map.setLayoutProperty('cyclones-layer', 'visibility', 'none');
    map.setLayoutProperty('cyclones-label', 'visibility', 'none');
  }, [cyclonesEnabled, mapReady]);

  // Pressure plays smoothly (3-hourly on global ECMWF, 1-hourly on regional Open-Meteo grid).
  const smoothPressure = field === 'pressure' && (useGlobalPressure || fieldPlan?.type === 'grid') && !radarEnabled;
  useEffect(() => {
    if (!playing || !smoothPressure) return;
    const stepHours = useGlobalPressure ? 3 : 1;
    const intervalMs = useGlobalPressure ? 650 : 320;
    const timer = window.setInterval(() => {
      setAnimHour((hour) => {
        const next = (hour ?? futureHours[forecastHourIndex]) + stepHours;
        return next > 72 ? 0 : next;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [forecastHourIndex, playing, smoothPressure, useGlobalPressure]);

  // A new field drops the animation hour (the step buttons apply again).
  useEffect(() => { setAnimHour(null); }, [field]);

  useEffect(() => {
    if (!playing || smoothPressure) return;
    if (radarEnabled && radarFrames.length >= 2) {
      playTimerRef.current = window.setInterval(() => {
        setRadarFrameIndex((index) => (index + 1) % radarFrames.length);
      }, 650);
    } else {
      playTimerRef.current = window.setInterval(() => {
        setForecastHourIndex((index) => (index + 1) % futureHours.length);
      }, 2200);
    }
    return () => {
      if (playTimerRef.current) window.clearInterval(playTimerRef.current);
    };
  }, [playing, radarEnabled, radarFrames.length, smoothPressure]);

  // Latin digits, like the legend numbers and readings.
  const locale = language === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB';
  const clock = (iso?: string) => iso
    ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
    : '';
  const usingSatWorldBase = !satLiveDetailZoom && !!cloudManifest?.satWorld?.times && Object.keys(cloudManifest.satWorld.times).length > 0;
  const activeSatTimes: SatTimes = usingSatWorldBase
    ? (cloudManifest?.satWorld?.times ?? satTimes)
    : (Object.keys(satTimes).length ? satTimes : (cloudManifest?.satWorld?.times ?? satTimes));
  const shownSats = viewSats.filter((key) => activeSatTimes[key]);
  const oldestSat = oldestSatelliteTime(shownSats, activeSatTimes);
  const baseSourceLabel = radarEnabled
    ? (language === 'ar' ? 'رادار الأمطار · رين فيور' : 'Rain radar · RainViewer')
    : aerosolEnabled
      ? fieldSourceLabel(currentAerosolRaster, language)
      : fieldRaster?.observedClouds && shownSats.length
        ? `${language === 'ar' ? 'رصد حقيقي · غيوم من الأقمار الصناعية' : 'Observed · satellite clouds'}: ${satelliteListText(shownSats, activeSatTimes, language)}`
      : fieldRaster
        ? fieldSourceLabel(fieldRaster, language)
        : fieldPlan?.type === 'unavailable'
          ? (language === 'ar' ? fieldPlan.notice.ar : fieldPlan.notice.en)
        : lightningEnabled
          ? (forecastHour === 0
            ? fieldSourceLabel(lightningRaster(), language)
            : useGlobalCape
              ? (language === 'ar' ? 'توقع احتمال العواصف الرعدية (CAPE) · ECMWF · يغطي العالم كله' : 'Thunderstorm potential (CAPE) · ECMWF · whole world')
              : capePlan?.type === 'grid' || capePlan?.type === 'loading'
                ? gridSourceLabel('cape', capePlan.model, language)
                : (language === 'ar' ? 'احتمال العواصف الرعدية: تعذّر تحميل التوقع الآن' : 'Thunderstorm potential: forecast unavailable right now'))
        : satelliteEnabled
          ? (shownSats.length
            ? `${language === 'ar' ? 'أقمار صناعية' : 'Satellites'}: ${satelliteListText(shownSats, activeSatTimes, language)}`
            : fieldSourceLabel(satelliteRaster(), language))
          : polarSatelliteEnabled
            ? fieldSourceLabel(polarSatelliteRaster(polarDate), language)
          : language === 'ar'
            ? 'خريطة الأساس'
            : 'Base map';
  // A field drawn over the satellite picture: name the satellites underneath too.
  const satUnderField = satelliteEnabled && (radarEnabled || aerosolEnabled || !!fieldRaster || lightningEnabled) && oldestSat;
  const mapSourceLabel = satUnderField
    ? `${baseSourceLabel} · ${language === 'ar' ? `تحتها صور أقمار صناعية (أقدم صورة ${clock(oldestSat)})` : `over satellite images (oldest ${clock(oldestSat)})`}`
    : baseSourceLabel;
  // Several layers at once (e.g. "everything on"): the source line names the main one, and this
  // line names every other layer drawn with it, so no layer on the map goes unnamed (1 Dec 2026).
  const alsoDrawn: string[] = [];
  const primary = radarEnabled ? 'radar' : aerosolEnabled ? 'dust' : fieldRaster || fieldPlan?.type === 'unavailable' ? 'field' : lightningEnabled ? 'lightning' : satelliteEnabled ? 'satellite' : polarSatelliteEnabled ? 'polar' : 'base';
  const capeAvailable = useGlobalCape || capePlan?.type === 'grid' || capePlan?.type === 'loading';
  if (polarSatelliteEnabled && primary !== 'polar') {
    alsoDrawn.push(language === 'ar' ? `القمر القطبي للقطبين (${polarDate || 'يومي'})` : `polar satellite (${polarDate || 'daily'})`);
  }
  if (aerosolEnabled && primary !== 'dust') {
    alsoDrawn.push(useGlobalAerosol
      ? (language === 'ar' ? 'إجمالي الهباء الجوي العالمي (NOAA GEFS)' : 'global total aerosols (NOAA GEFS)')
      : (language === 'ar' ? 'الغبار (Meteosat-12)' : 'dust (Meteosat-12)'));
  }
  if (fieldRaster && primary !== 'field') alsoDrawn.push(fieldSourceLabel(fieldRaster, language));
  if (lightningEnabled && primary !== 'lightning') {
    alsoDrawn.push(forecastHour === 0
      ? (language === 'ar'
        ? `البروق المرصودة${mtgTimes.lightning ? ` (${clock(mtgTimes.lightning)})` : ''}`
        : `observed lightning${mtgTimes.lightning ? ` (${clock(mtgTimes.lightning)})` : ''}`)
      : capeAvailable
        ? (language === 'ar' ? 'احتمال العواصف الرعدية' : 'thunderstorm potential')
        : (language === 'ar' ? 'احتمال العواصف الرعدية (تعذّر التحميل)' : 'thunderstorm potential (unavailable)'));
  }
  const alsoDrawnText = alsoDrawn.length
    ? `${language === 'ar' ? 'ومعها: ' : 'Also shown: '}${alsoDrawn.join(language === 'ar' ? '، ' : ', ')}`
    : '';
  /** One tidy line under the source: what follows the model buttons and what was used instead. */
  const globalFieldNotice = (): Notice | undefined => {
    if (!useGlobalField) return undefined;
    if (useGlobalFieldFallback && forecastSource in GRID_MODELS) {
      const m = forecastSource as GridModelKey;
      return {
        ar: `تعذّر تحميل ${modelName(m, 'ar')} الآن، فعرضنا النموذج الأوروبي ECMWF (للعالم كله) بدلًا منه`,
        en: `Couldn't load ${modelName(m, 'en')} right now — showing whole-world ECMWF instead`
      };
    }
    if (forecastSource !== 'ecmwf' && !(forecastSource in GRID_MODELS)) {
      const labelAr = fieldOptions.find((o) => o.key === field)?.ar ?? 'الحقل';
      const labelEn = fieldOptions.find((o) => o.key === field)?.en.toLowerCase() ?? 'field';
      return {
        ar: `التجميع يخص توقع الموقع فقط؛ ${labelAr} على الخريطة من النموذج الأوروبي ECMWF (للعالم كله)`,
        en: `The blend is for the location forecast; the map's ${labelEn} comes from European ECMWF (whole world)`
      };
    }
    return undefined;
  };
  const sourceNotice: Notice | undefined = radarEnabled
    ? singleSourceNotice('radar', forecastSource)
    : aerosolEnabled
      ? singleSourceNotice(useGlobalAerosol ? 'aerosolGlobal' : 'dust', forecastSource)
      : field !== 'none'
        ? (field === 'dust' && hasGlobalDust
          ? singleSourceNotice('dustGlobal', forecastSource)
          : field === 'uv'
            ? singleSourceNotice('uv', forecastSource)
            : useGlobalField
              ? globalFieldNotice()
              : fieldPlan && fieldPlan.type !== 'unavailable'
                ? fieldPlan.notice
                : field === 'dust'
                  ? singleSourceNotice('dust', forecastSource)
                  : field === 'clouds' && forecastHour === 0
                    ? singleSourceNotice('cloudsNow', forecastSource)
                    : undefined)
        : lightningEnabled
          ? (forecastHour === 0
            ? singleSourceNotice('lightningNow', forecastSource)
            : useGlobalCape
              ? (forecastSource !== 'ecmwf' && !(forecastSource in GRID_MODELS)
                ? { ar: 'التجميع يخص توقع الموقع فقط؛ احتمال العواصف على الخريطة من ECMWF (للعالم كله)', en: 'The blend is for the location forecast; thunderstorm potential on the map comes from ECMWF (whole world)' }
                : forecastSource in GRID_MODELS && forecastSource !== 'ecmwf'
                  ? { ar: `تعذّر تحميل ${modelName(forecastSource as GridModelKey, 'ar')} الآن، فعرضنا ECMWF (للعالم كله) بدلًا منه`, en: `Couldn't load ${modelName(forecastSource as GridModelKey, 'en')} — showing whole-world ECMWF instead` }
                  : undefined)
              : capePlan?.notice)
          : satelliteEnabled
            ? singleSourceNotice('satellite', forecastSource)
            : polarSatelliteEnabled
              ? singleSourceNotice('polarSatellite', forecastSource)
              : undefined;
  const sourceNoticeText = sourceNotice ? (language === 'ar' ? sourceNotice.ar : sourceNotice.en) : '';
  const activeFieldOption = fieldOptions.find((option) => option.key === field);
  const activeMapLegend = radarEnabled
    ? radarLegend
    : aerosolEnabled
      ? currentAerosolRaster.legend
      : lightningEnabled
        ? lightningRaster().legend
        : fieldRaster?.legend;
  // Several layers on: carry every secondary active layer's legend (bands, wind, or pressure)
  // so no active layer on the map is ever left without its legend.
  const extraLegends: Array<{ title: string; legend: MapLegend }> = [];
  if ((radarEnabled || aerosolEnabled) && lightningEnabled) {
    const lLegend = lightningRaster().legend;
    if (lLegend) extraLegends.push({ title: t.lightning, legend: lLegend });
  }
  if ((radarEnabled || aerosolEnabled || lightningEnabled) && fieldRaster?.legend && activeFieldOption
    && !(aerosolEnabled && field === 'dust')) {
    extraLegends.push({
      title: language === 'ar' ? activeFieldOption.ar : activeFieldOption.en,
      legend: fieldRaster.legend
    });
  }
  const activeLegendTitle = radarEnabled
    ? (language === 'ar' ? 'رادار الأمطار' : 'Rain radar')
    : aerosolEnabled
      ? (language === 'ar' ? 'الغبار والهباء الجوي' : 'Dust and aerosol')
      : lightningEnabled
        ? t.lightning
      : activeFieldOption
        ? (language === 'ar' ? activeFieldOption.ar : activeFieldOption.en)
        : '';
  const activeLegendBaseNote = radarEnabled
    ? undefined
    : aerosolEnabled
      ? (language === 'ar' ? currentAerosolRaster.noteAr : currentAerosolRaster.noteEn)
    : lightningEnabled
      ? (language === 'ar' ? lightningRaster().noteAr : lightningRaster().noteEn)
    : language === 'ar'
      ? fieldRaster?.noteAr
      : fieldRaster?.noteEn;

  const dayClock = (iso?: string) => iso
    ? new Intl.DateTimeFormat(locale, { weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
    : '';
  const dayName = (iso?: string) => iso
    ? new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(new Date(iso))
    : '';
  const radarTime = radarFrames[radarFrameIndex] ? clock(new Date(radarFrames[radarFrameIndex].time * 1000).toISOString()) : '';
  // Grid layers (clouds +6…, CAPE, model fields) draw the nearest whole hour of now + step.
  const gridHourIso = new Date(mapStepTime(forecastHour)).toISOString();
  const satelliteImageText = (iso?: string) => iso
    ? (language === 'ar' ? `صورة القمر: ${clock(iso)}` : `Satellite image: ${clock(iso)}`)
    : (language === 'ar' ? 'جاري جلب آخر صورة…' : 'Loading the latest image…');
  const satelliteTimeText = oldestSat
    ? (shownSats.length > 1
      ? (language === 'ar' ? `أقدم صورة ظاهرة: ${clock(oldestSat)}` : `Oldest image shown: ${clock(oldestSat)}`)
      : satelliteImageText(oldestSat))
    : satelliteImageText(undefined);
  const shownHour = field === 'pressure' ? pressureHour : forecastHour;
  const forecastTimeLabel = shownHour === 0 ? (language === 'ar' ? 'الآن' : 'Now') : (language === 'ar' ? `+${shownHour} س` : `+${shownHour}h`);
  // Exact rain window in local time, e.g. «من الخميس 04:00 إلى 10:00»; the end gets its own
  // day name when the window crosses midnight («من الثلاثاء 09:00 م إلى الأربعاء 03:00 ص»).
  const rainWindowEnd = fieldRaster?.windowStart && fieldRaster.validTime
    && dayName(fieldRaster.windowStart) !== dayName(fieldRaster.validTime)
    ? dayClock(fieldRaster.validTime)
    : clock(fieldRaster?.validTime);
  const rainWindowText = fieldRaster?.timeKind === 'window6h' && fieldRaster.windowStart && fieldRaster.validTime
    ? (language === 'ar'
      ? `مجموع المطر من ${dayClock(fieldRaster.windowStart)} إلى ${rainWindowEnd}`
      : `Rain total from ${dayClock(fieldRaster.windowStart)} to ${rainWindowEnd}`)
    : '';
  // DWD's daily UV covers only today + 2 days: later steps show the last covered day.
  const uvClamped = fieldRaster?.timeKind === 'daily' && !!fieldRaster.validTime
    && fieldRaster.validTime.slice(0, 10) < new Date(Date.now() + forecastHour * 3600000).toISOString().slice(0, 10);
  /** The time the map actually shows, in local time, worded for a normal reader. */
  const aerosolOnlyTime = aerosolEnabled && (!fieldRaster || forecastHour === 0 || field === 'dust');
  const mapTimeText = radarEnabled
    ? (radarTime
      ? (language === 'ar' ? `رصد الرادار: ${radarTime}` : `Radar scan: ${radarTime}`)
      : (language === 'ar' ? 'جاري تحميل إطارات الرادار…' : 'Loading radar frames…'))
    : aerosolOnlyTime
      ? (useGlobalAerosol && globalFieldFrame
        ? `${forecastTimeLabel} · ${language === 'ar' ? 'توقع ليوم ' : 'forecast for '}${dayClock(globalFieldFrame.valid)}`
        : satelliteImageText(mtgTimes.dust))
      : fieldRaster
        ? fieldRaster.observedClouds
          ? `${language === 'ar' ? 'رصد حقيقي' : 'Observed'} · ${satelliteTimeText}`
          : field === 'dust' && !hasGlobalDust
            ? `${language === 'ar' ? 'رصد حقيقي' : 'Observed'} · ${satelliteImageText(mtgTimes.dust)}`
            : fieldRaster.timeKind === 'window6h'
              ? `${forecastTimeLabel} · ${rainWindowText}`
              : fieldRaster.timeKind === 'daily'
                ? (language === 'ar'
                  ? `${forecastTimeLabel} · أعلى قيمة يوم ${dayName(fieldRaster.validTime)}${uvClamped ? ' (آخر يوم متوفر من المصدر)' : ''}`
                  : `${forecastTimeLabel} · ${dayName(fieldRaster.validTime)} daily maximum${uvClamped ? ' (last day the source covers)' : ''}`)
                : `${forecastTimeLabel} · ${language === 'ar' ? 'توقع ليوم ' : 'forecast for '}${dayClock(fieldRaster.validTime)}`
        : lightningEnabled
          ? (forecastHour === 0
            ? (mtgTimes.lightning
              ? (language === 'ar' ? `بروق مرصودة لغاية ${clock(mtgTimes.lightning)}` : `Lightning observed up to ${clock(mtgTimes.lightning)}`)
              : satelliteImageText(undefined))
            : `${forecastTimeLabel} · ${language === 'ar' ? 'توقع ليوم ' : 'forecast for '}${dayClock(useGlobalCape && globalCapeFrame ? globalCapeFrame.valid : gridHourIso)}`)
          : satelliteEnabled
            ? satelliteTimeText
            : polarSatelliteEnabled
              ? (polarDate
                ? (language === 'ar' ? `صورة يومية للقطبين: ${polarDate}` : `Daily polar mosaic: ${polarDate}`)
                : satelliteImageText(undefined))
              : `${forecastTimeLabel} · ${dayClock(new Date().toISOString())}`;
  // Model run behind the forecast that is drawn (shown under the legend).
  const runIso = aerosolEnabled && useGlobalAerosol
    ? cloudManifest?.gefsRun
    : lightningEnabled && !fieldRaster
      ? (forecastHour > 0 ? (useGlobalCape ? cloudManifest?.run : capePlan?.type === 'grid' ? capePlan.grid.runTime : undefined) : undefined)
      : fieldRaster?.timeKind === 'instant' || fieldRaster?.timeKind === 'window6h'
        ? fieldRaster.runTime
        : undefined;
  const runText = runIso && !radarEnabled && !(aerosolEnabled && !useGlobalAerosol)
    ? (language === 'ar' ? `تشغيل النموذج: ${dayClock(runIso)}` : `Model run: ${dayClock(runIso)}`)
    : '';
  const readingTimeText = fieldRaster?.timeKind === 'window6h'
    ? rainWindowText
    : fieldRaster?.observedClouds
      ? (language === 'ar' ? 'توقع النموذج لهذه الساعة (الخريطة = رصد القمر الصناعي)' : 'Model value for this hour (map = satellite observation)')
      : field === 'dust' && !hasGlobalDust
        ? (language === 'ar' ? 'تقدير كمية الغبار من نموذج CAMS (الخريطة = رصد القمر)' : 'CAMS model dust estimate (map = satellite observation)')
        : forecastTimeLabel;
  const activeLegendNote = [
    activeLegendBaseNote,
    !lightningEnabled && fieldRaster?.timeKind === 'window6h' ? rainWindowText : '',
    runText
  ].filter(Boolean).join(' · ') || undefined;

  /** Step button to highlight: while the pressure plays, the last step already passed. */
  const activeStepIndex = field === 'pressure' && animHour !== null
    ? futureHours.reduce((best, hour, index) => (hour <= animHour ? index : best), 0)
    : forecastHourIndex;

  const changeProjection = (mode: ProjectionMode) => {
    setProjection(mode);
    setPendingLocation(null);
    if (isCompactMapViewport()) setLayersOpen(false);
    mapRef.current?.flyTo({
      center: [location.lon, location.lat],
      // Globe: size the ball to ~80 % of the map's short side (at 1920 the old fixed zoom
      // 1.35 drew a 400-px ball in a 1250-px box — preview QA 1 Dec 2026).
      zoom: mode === 'globe' ? globeFitZoom(mapRef.current) : 5,
      pitch: 0,
      bearing: 0,
      duration: 900
    });
  };

  const toggleRadar = (enabled: boolean) => {
    setError('');
    setRadarEnabled(enabled);
    if (enabled) {
      setAerosolEnabled(false);
      setPlaying(false);
    }
  };

  const toggleAerosol = (enabled: boolean) => {
    setError('');
    setAerosolEnabled(enabled);
    if (enabled) {
      setRadarEnabled(false);
      setPlaying(false);
    }
  };

  const confirmPendingLocation = () => {
    if (!pendingLocation) return;
    onLocationSelectRef.current(pendingLocation);
    setPendingLocation(null);
  };

  // Keep the zoom buttons visible: when the colour legend sits in the same bottom corner,
  // lift the map controls above it (the legend height changes per field).
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || typeof ResizeObserver === 'undefined') return;
    let observed: Element | null = null;
    let observedStatus: Element | null = null;
    const resize = new ResizeObserver(() => update());
    const update = () => {
      const legend = shell.querySelector('.map-color-legend');
      if (legend !== observed) {
        if (observed) resize.unobserve(observed);
        if (legend) resize.observe(legend);
        observed = legend;
      }
      // Phone: the source card and the legend share the same bottom corner — keep the legend above the card.
      const status = shell.querySelector('.map-status') as HTMLElement | null;
      const legendEl = legend as HTMLElement | null;
      if (legendEl) {
        legendEl.style.bottom = '';
        if (status && window.matchMedia('(max-width: 780px)').matches) {
          const s = status.getBoundingClientRect();
          const l = legendEl.getBoundingClientRect();
          const overlapX = l.left < s.right && l.right > s.left;
          if (overlapX && l.bottom > s.top - 6) {
            legendEl.style.bottom = `${Math.round(shell.getBoundingClientRect().bottom - s.top + 8)}px`;
          }
        }
      }
      if (status !== observedStatus) {
        if (observedStatus) resize.unobserve(observedStatus);
        if (status) resize.observe(status);
        observedStatus = status;
      }
      // The «tap any point» hint and the error line sat at a fixed 158/198 px and ran into the
      // source card once it grew to 3–4 lines (preview QA 1 Dec 2026): stack them under the card.
      const toolbar = shell.querySelector('.map-toolbar') as HTMLElement | null;
      const anchor = status ?? toolbar;
      if (anchor) {
        const below = Math.round(anchor.getBoundingClientRect().bottom - shell.getBoundingClientRect().top + 8);
        const hint = shell.querySelector('.map-instruction') as HTMLElement | null;
        const errorLine = shell.querySelector('.map-error') as HTMLElement | null;
        if (hint) hint.style.top = `${below}px`;
        if (errorLine) errorLine.style.top = `${below + (hint && hint.offsetParent ? hint.offsetHeight + 6 : 0)}px`;
      }
      const shellBox = shell.getBoundingClientRect();
      const liftControl = (ctrl: HTMLElement | null, blockers: Array<HTMLElement | null>) => {
        if (!ctrl) return;
        ctrl.style.bottom = '';
        const ctrlBox = ctrl.getBoundingClientRect();
        let topLimit = Infinity;
        for (const blocker of blockers) {
          if (!blocker || !blocker.offsetParent) continue;
          const b = blocker.getBoundingClientRect();
          const overlapX = b.left < ctrlBox.right + 4 && b.right > ctrlBox.left - 4;
          const overlapY = b.top < ctrlBox.bottom + 4 && b.bottom > ctrlBox.top - 4;
          if (overlapX && (overlapY || b.top < ctrlBox.bottom)) {
            if (b.bottom > shellBox.bottom - 320) {
              topLimit = Math.min(topLimit, b.top);
            }
          }
        }
        if (Number.isFinite(topLimit)) {
          ctrl.style.bottom = `${Math.round(shellBox.bottom - topLimit + 8)}px`;
        }
      };
      liftControl(shell.querySelector('.maplibregl-ctrl-bottom-left') as HTMLElement | null, [legendEl, status]);
      liftControl(shell.querySelector('.maplibregl-ctrl-bottom-right') as HTMLElement | null, [legendEl, status]);
    };
    const mutation = new MutationObserver(() => update());
    mutation.observe(shell, { childList: true, subtree: true });
    window.addEventListener('resize', update);
    update();
    return () => { mutation.disconnect(); resize.disconnect(); window.removeEventListener('resize', update); };
  }, []);

  const toggleFullscreen = async () => {
    const shell = shellRef.current;
    if (!shell) return;
    if (document.fullscreenElement === shell) {
      try {
        await document.exitFullscreen();
      } catch {
        setIsFullscreen(false);
      }
      return;
    }
    if (cssFullscreen) {
      setCssFullscreen(false);
      setIsFullscreen(false);
      return;
    }
    if (typeof shell.requestFullscreen === 'function') {
      try {
        await Promise.race([
          shell.requestFullscreen(),
          new Promise<void>((resolve) => window.setTimeout(resolve, 180))
        ]);
        const rect = shell.getBoundingClientRect();
        if (
          document.fullscreenElement === shell
          && rect.width >= window.innerWidth - 4
          && rect.height >= window.innerHeight - 4
        ) {
          return;
        }
        if (document.fullscreenElement === shell) {
          await document.exitFullscreen().catch(() => undefined);
        }
      } catch {
        // Fall back to viewport-fixed fullscreen if Fullscreen API is rejected or ignored.
      }
    }
    setCssFullscreen(true);
    setIsFullscreen(true);
  };

  useEffect(() => {
    const onFullscreenChange = () => {
      const nativeActive = document.fullscreenElement === shellRef.current;
      if (nativeActive) {
        setCssFullscreen(false);
        setIsFullscreen(true);
      } else if (!cssFullscreen) {
        setIsFullscreen(false);
      }
      requestAnimationFrame(() => mapRef.current?.resize());
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [cssFullscreen]);

  useEffect(() => {
    if (!cssFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.body.classList.add('map-css-fullscreen');
    const resizeNow = () => mapRef.current?.resize();
    requestAnimationFrame(resizeNow);
    const t = window.setTimeout(resizeNow, 120);
    return () => {
      window.clearTimeout(t);
      document.body.style.overflow = previousOverflow;
      document.body.classList.remove('map-css-fullscreen');
      requestAnimationFrame(resizeNow);
      window.setTimeout(resizeNow, 120);
    };
  }, [cssFullscreen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (cssFullscreen) {
        setCssFullscreen(false);
        setIsFullscreen(false);
        return;
      }
      if (layersOpen) setLayersOpen(false);
      if (creditsOpen) setCreditsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cssFullscreen, layersOpen, creditsOpen]);

  const cancelPendingLocation = () => {
    setPendingLocation(null);
  };

  const expectedMslKey = useGlobalPressure && cloudManifest && globalFieldFrame?.msl
    ? `${cloudManifest.run}:${globalFieldFrame.msl}`
    : '';
  const globalPressurePending = useGlobalPressure && (!globalPressureData || globalPressureData.key !== expectedMslKey);
  const layerLoadingActive = (
    fieldLoading
    || shaderFieldLoading
    || waitingForGlobalManifest
    || globalPressurePending
    || (!!tileRaster?.observedClouds && !observedCloudsTileUrl && !satWorldCloudsUrl)
  ) && field !== 'none';
  const cleanToggleLabel = overlaysHidden
    ? (language === 'ar' ? 'إظهار البطاقات' : 'Show cards')
    : (language === 'ar' ? 'إخفاء البطاقات' : 'Hide cards');
  const fullscreenToggleLabel = isFullscreen
    ? (language === 'ar' ? 'إنهاء ملء الشاشة' : 'Exit fullscreen')
    : (language === 'ar' ? 'ملء الشاشة' : 'Fullscreen');
  const statusToggleLabel = statusCollapsed
    ? (language === 'ar' ? 'إظهار تفاصيل المصدر والزمن' : 'Expand source and time')
    : (language === 'ar' ? 'طي بطاقة المصدر والزمن' : 'Collapse source and time');

  return (
    <div
      className={[
        'weather-map-shell',
        isFullscreen ? 'is-fullscreen' : '',
        cssFullscreen ? 'is-css-fullscreen' : '',
        layersOpen ? 'has-layers-open' : '',
        overlaysHidden ? 'is-clean-view' : ''
      ].filter(Boolean).join(' ')}
      ref={shellRef}
    >
      <div className="map-toolbar glass-card">
        <div className="projection-switch">
          <button
            type="button"
            className={projection === 'flat' ? 'active' : ''}
            onClick={() => changeProjection('flat')}
          >
            <FiMap /> {t.flatMap}
          </button>
          <button
            type="button"
            className={projection === 'globe' ? 'active' : ''}
            onClick={() => changeProjection('globe')}
          >
            <FiGlobe /> {t.globe}
          </button>
        </div>
        <button
          type="button"
          className={`layers-toggle${layersOpen ? ' active' : ''}`}
          aria-label={t.layers}
          aria-expanded={layersOpen}
          title={t.layers}
          onClick={() => {
            setLayersOpen((value) => {
              const next = !value;
              if (next) setCreditsOpen(false);
              return next;
            });
          }}
        >
          <FiLayers /> <span className="compact-label">{t.layers}</span>
        </button>
        <button
          type="button"
          className="map-live-button"
          aria-label={locating ? t.locating : t.liveLocation}
          aria-busy={locating}
          title={locating ? t.locating : t.liveLocation}
          disabled={locating}
          onClick={onUseCurrentLocation}
        >
          {locating ? <span className="mini-loader" /> : <FiCrosshair />}
          <span className="compact-label">{locating ? t.locating : t.liveLocation}</span>
        </button>
        <button
          type="button"
          className="map-center-button"
          aria-label={location.name}
          title={location.name}
          onClick={() => {
            setPendingLocation(null);
            mapRef.current?.flyTo({ center: [location.lon, location.lat], zoom: 7 });
          }}
        >
          <FiMapPin /> <span className="compact-label">{location.name}</span>
        </button>
        <button
          type="button"
          className={`map-credits-toggle${creditsOpen ? ' active' : ''}`}
          aria-label={creditsOpen ? t.hideMapCredits : t.mapCredits}
          aria-expanded={creditsOpen}
          title={creditsOpen ? t.hideMapCredits : t.mapCredits}
          onClick={() => {
            setCreditsOpen((value) => {
              const next = !value;
              if (next) setLayersOpen(false);
              return next;
            });
          }}
        >
          <FiInfo /> <span className="compact-label">{t.mapCredits}</span>
        </button>
        <button
          type="button"
          className={`map-clean-toggle${overlaysHidden ? ' active' : ''}`}
          aria-label={cleanToggleLabel}
          aria-pressed={overlaysHidden}
          title={cleanToggleLabel}
          onClick={() => {
            setOverlaysHidden((value) => {
              const next = !value;
              if (next) {
                setLayersOpen(false);
                setCreditsOpen(false);
              }
              return next;
            });
          }}
        >
          {overlaysHidden ? <FiEye /> : <FiEyeOff />}
          <span className="compact-label">{cleanToggleLabel}</span>
        </button>
        <button
          type="button"
          className={`map-fullscreen-toggle${isFullscreen ? ' active' : ''}`}
          aria-label={fullscreenToggleLabel}
          aria-pressed={isFullscreen}
          title={fullscreenToggleLabel}
          onClick={toggleFullscreen}
        >
          {isFullscreen ? <FiMinimize2 /> : <FiMaximize2 />}
          <span className="compact-label">
            {isFullscreen
              ? (language === 'ar' ? 'تصغير' : 'Exit')
              : (language === 'ar' ? 'ملء الشاشة' : 'Fullscreen')}
          </span>
        </button>
      </div>

      {creditsOpen && (
        <div className="map-credits-popover glass-card">
          <strong>{t.mapCredits}</strong>
          <p>
            {language === 'ar'
              ? 'خريطة الأساس: بيانات خرائط مفتوحة · حقول التوقع العالمية (الحرارة، الهطول، الغيوم، الرياح، الرطوبة، الضغط ومسارات المنخفضات، احتمال العواصف الرعدية): بيانات ECMWF المفتوحة (IFS 0.25° · CC-BY 4.0) · الغبار وإجمالي الهباء الجوي العالمي: NOAA GEFS-Aerosols (0.25°) · الأشعة فوق البنفسجية ونموذج ICON والبدائل: الأرصاد الألمانية (DWD) والنماذج الأخرى (GFS، GEM، JMA) عبر أوبن ميتيو · قراءات المواقع: أوبن ميتيو · الرادار: رين فيور · الأقمار الثابتة والغيوم المرصودة: © يومتسات 2026 (Meteosat-12/9)، الأرصاد اليابانية (Himawari-9)، نوا/ناسا (GOES) · القمر القطبي للقطبين: ناسا GIBS (VIIRS NOAA-20) · البروق الحية: © يومتسات 2026 (Meteosat-12) · الأعاصير: نظام الإنذار العالمي'
              : 'Base map: open map data · Whole-world forecast layers (temperature, rain, clouds, wind, humidity, pressure & tracks, thunderstorm potential): ECMWF open data (IFS 0.25° · CC-BY 4.0) · Global dust & total aerosols: NOAA GEFS-Aerosols (0.25°) · UV, ICON and model fallbacks: DWD and other models (GFS, GEM, JMA) via Open-Meteo · Point readings: Open-Meteo · Radar: RainViewer · Geostationary satellites and observed clouds: © EUMETSAT 2026 (Meteosat-12/9), JMA (Himawari-9), NOAA/NASA (GOES) · Polar satellite: NASA GIBS (VIIRS NOAA-20) · Live lightning: © EUMETSAT 2026 (Meteosat-12) · Cyclones: GDACS'}
          </p>
        </div>
      )}

      {layersOpen && (
        <aside className="map-layers-panel glass-card">
          <div className="map-layers-header">
            <strong>{t.layers}</strong>
            <button
              type="button"
              className="map-panel-close"
              aria-label={language === 'ar' ? 'إغلاق طبقات الخريطة' : 'Close map layers'}
              onClick={() => setLayersOpen(false)}
            >
              <FiX />
            </button>
          </div>
          <div className="map-layer-section">
            <strong>{language === 'ar' ? 'مصدر التوقعات (الموقع والخريطة)' : 'Forecast source (location and map)'}</strong>
            <div className="map-model-options">
              <button
                type="button"
                className={forecastSource === 'blend' ? 'active' : ''}
                onClick={() => onForecastSourceChange('blend')}
              >
                <FiGlobe /> {t.blend}
              </button>
              {weatherModels.map((model) => (
                <button
                  type="button"
                  className={forecastSource === model.key ? 'active' : ''}
                  key={`map-model-${model.key}`}
                  onClick={() => onForecastSourceChange(model.key)}
                >
                  <CountryFlag countryCode={model.countryCode} label={language === 'ar' ? model.nameAr : model.nameEn} />
                  {model.label}
                </button>
              ))}
              <button
                type="button"
                className={forecastSource === 'custom' ? 'active' : ''}
                onClick={() => onForecastSourceChange('custom')}
              >
                <FiLayers /> {t.customBlend}
              </button>
            </div>
            <small className="map-layer-note">
              {language === 'ar'
                ? 'الأزرار تغيّر توقع الموقع وحقول الخريطة: الحرارة، الهطول، توقع الغيوم، الرياح، الرطوبة، الضغط واحتمال العواصف. للأشعة والغبار والرادار والقمر الصناعي مصدر واحد لكلٍّ منها'
                : 'The buttons change the location forecast and the map fields: temperature, precipitation, cloud forecast, wind, humidity, pressure and thunderstorm potential. UV, dust, radar and satellite have one source each'}
            </small>
          </div>

          <div className="map-layer-section">
            <strong>{language === 'ar' ? 'حقل الطقس' : 'Weather field'}</strong>
            <div className="field-options">
              {fieldOptions.map((option) => (
                <button
                  type="button"
                  key={option.key}
                  className={[
                    field === option.key ? 'active' : '',
                    option.key === 'none' ? 'field-none-option' : ''
                  ].filter(Boolean).join(' ')}
                  onClick={() => setField(option.key)}
                >
                  {option.icon}
                  {language === 'ar' ? option.ar : option.en}
                </button>
              ))}
            </div>
          </div>

          <div className="map-layer-section">
            <strong>{language === 'ar' ? 'الرصد والأقمار الصناعية' : 'Observations and satellite'}</strong>
            <label><input type="checkbox" checked={radarEnabled} onChange={(event) => toggleRadar(event.target.checked)} /> {t.radar}</label>
            <label><input type="checkbox" checked={satelliteEnabled} onChange={(event) => setSatelliteEnabled(event.target.checked)} /> {t.satellite}</label>
            <label>
              <input
                type="checkbox"
                checked={polarSatelliteEnabled}
                onChange={(event) => {
                  setError('');
                  setPolarSatelliteEnabled(event.target.checked);
                }}
              />
              {t.polarSatellite}
            </label>
            <label><input type="checkbox" checked={aerosolEnabled} onChange={(event) => toggleAerosol(event.target.checked)} /> {t.dustLayer}</label>
            <label>
              <input
                type="checkbox"
                checked={cyclonesEnabled}
                onChange={(event) => {
                  setError('');
                  setCyclonesEnabled(event.target.checked);
                }}
              />
              {t.cyclones}
            </label>
            <label>
              <input
                type="checkbox"
                checked={lightningEnabled}
                onChange={(event) => {
                  setError('');
                  setLightningEnabled(event.target.checked);
                }}
              />
              {t.lightning}
            </label>
            <small className="map-layer-note">
              {language === 'ar'
                ? 'يمكن الجمع بين الأقمار الصناعية والأعاصير وأي حقل طقس. وللحفاظ على السلاسة والوضوح يعمل الرادار أو الهباء الجوي، واحدًا فقط في الوقت نفسه.'
                : 'Satellite, cyclones and any weather field can be combined. For clarity and performance, radar and aerosol are mutually exclusive.'}
            </small>
          </div>
        </aside>
      )}

      <div className="weather-map" ref={containerRef} />

      {!overlaysHidden && activeMapLegend && activeLegendTitle && !pendingLocation && (
        <MapLegendCard
          language={language}
          legend={activeMapLegend}
          note={activeLegendNote}
          title={activeLegendTitle}
          extras={extraLegends}
        />
      )}

      {pendingLocation && (
        <div className="map-selection-card glass-card" role="status">
          <div className="map-selection-place">
            <strong>{language === 'ar' ? 'موقع محدد على الخريطة' : 'Selected map location'}</strong>
            <span>
              {pendingLocation.lat.toFixed(5)}، {pendingLocation.lon.toFixed(5)}
            </span>
          </div>
          {selectedFieldReading && activeFieldOption && (
            <div className="map-selection-reading">
              <span>{language === 'ar' ? activeFieldOption.ar : activeFieldOption.en}</span>
              <strong>{selectedFieldReading.text}</strong>
              <small>
                {language === 'ar' ? 'قراءة الموقع المحدد' : 'Selected-location reading'}
                {' · '}
                {readingTimeText}
              </small>
            </div>
          )}
          <div className="map-selection-actions">
            <button type="button" className="confirm" onClick={confirmPendingLocation}>
              <FiCheck /> {language === 'ar' ? 'عرض التوقعات' : 'View forecast'}
            </button>
            <button type="button" onClick={cancelPendingLocation}>
              <FiX /> {language === 'ar' ? 'إلغاء' : 'Cancel'}
            </button>
          </div>
        </div>
      )}

      {loading && (
        <div className="map-loading">
          <span className="mini-loader" />
          <strong>{t.mapLoading}</strong>
        </div>
      )}

      {!overlaysHidden && !pendingLocation && (
        <div className={`map-status glass-card${statusCollapsed ? ' is-collapsed' : ''}`}>
          {statusCollapsed ? (
            <div className="map-status-collapsed-summary">
              {layerLoadingActive && <span className="mini-loader" />}
              <strong>{location.name}</strong>
              <span>·</span>
              <span>{mapTimeText}</span>
            </div>
          ) : (
            <>
              <div>
                <span>{language === 'ar' ? 'المصدر' : 'Source'}</span>
                <strong>{mapSourceLabel}</strong>
                {alsoDrawnText && <small className="map-source-notice map-source-also">{alsoDrawnText}</small>}
                {sourceNoticeText && <small className="map-source-notice">{sourceNoticeText}</small>}
                {layerLoadingActive && (
                  <small className="map-source-notice map-field-loading"><span className="mini-loader" />{language === 'ar' ? 'جاري تحميل الطبقة…' : 'Loading the layer…'}</small>
                )}
              </div>
              <div>
                <span>{language === 'ar' ? 'الزمن' : 'Time'}</span>
                <strong>
                  {mapTimeText}
                </strong>
              </div>
              <div><span>{language === 'ar' ? 'الموقع المختار' : 'Selected location'}</span><strong>{location.name}</strong></div>
            </>
          )}
          <button
            type="button"
            className="map-status-toggle"
            aria-expanded={!statusCollapsed}
            aria-label={statusToggleLabel}
            title={statusToggleLabel}
            onClick={() => setStatusCollapsed((value) => !value)}
          >
            {statusCollapsed ? <FiChevronDown /> : <FiChevronUp />}
          </button>
        </div>
      )}

      {(field !== 'none' || radarEnabled || aerosolEnabled || lightningEnabled) && (
      <div className="map-timeline glass-card">
        {radarEnabled && radarFrames.length > 0 ? (
          <>
            <button type="button" onClick={() => setPlaying((value) => !value)} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? <FiPause /> : <FiPlay />}
            </button>
            <input
              type="range"
              min="0"
              max={Math.max(0, radarFrames.length - 1)}
              value={radarFrameIndex}
              onChange={(event) => setRadarFrameIndex(Number(event.target.value))}
            />
            <strong>{radarTime}</strong>
            <small>{language === 'ar' ? 'رصد سابق للرادار' : 'Observed radar history'}</small>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setPlaying((value) => !value)}
              aria-label={playing ? (language === 'ar' ? 'إيقاف الحركة' : 'Pause') : (language === 'ar' ? 'تشغيل الحركة' : 'Play')}
            >
              {playing ? <FiPause /> : <FiPlay />}
            </button>
            <div className="forecast-time-options">
              {futureHours.map((hour, index) => (
                <button
                  type="button"
                  key={hour}
                  className={activeStepIndex === index ? 'active' : ''}
                  onClick={() => { setAnimHour(null); setForecastHourIndex(index); }}
                >
                  {hour === 0 ? (language === 'ar' ? 'الآن' : 'Now') : `+${hour}`}
                </button>
              ))}
            </div>
            <small>
              {smoothPressure && animHour !== null
                ? (language === 'ar' ? `حركة ساعة بساعة · +${animHour} س` : `Hour by hour · +${animHour}h`)
                : (language === 'ar' ? 'توقع زمني من مصدر طبقة الخريطة' : 'Timeline from the map-layer source')}
            </small>
          </>
        )}
      </div>
      )}

      {!overlaysHidden && !hintDismissed && !pendingLocation && (
        <div className="map-instruction">
          <FiMapPin />
          <span>{t.selectOnMap}</span>
          <button
            type="button"
            className="map-instruction-close"
            aria-label={language === 'ar' ? 'إغلاق التلميح' : 'Dismiss hint'}
            onClick={() => setHintDismissed(true)}
          >
            <FiX />
          </button>
        </div>
      )}
      {error && <div className="map-error">{error}</div>}
    </div>
  );
}
