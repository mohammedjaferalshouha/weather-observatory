import { mapNowHour, mapStepTime } from '../services/dwdRuns';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FiActivity,
  FiCheck,
  FiChevronDown,
  FiChevronLeft,
  FiChevronRight,
  FiChevronUp,
  FiCloud,
  FiCloudRain,
  FiCloudSnow,
  FiCompass,
  FiCrosshair,
  FiDroplet,
  FiEye,
  FiEyeOff,
  FiFastForward,
  FiGlobe,
  FiInfo,
  FiLayers,
  FiMap,
  FiMapPin,
  FiMaximize2,
  FiMinimize2,
  FiNavigation,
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
  fetchWeatherMapReading,
  formatFieldReading,
  type RadarFrame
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
  renderFieldImage,
  sampleRegionalFieldPoint,
  sampleRegionalGridPoint
} from '../services/regionalGrid';
import { latestMtgTime } from '../services/mtgImagery';
import {
  cloudFrameBracket,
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
  loadRadarCoverage,
  manifestForecastHours,
  pinGlobalGridImage,
  prefetchGlobalGridImage,
  resolvePressureFile,
  type CloudManifest,
  type GlobalModelKey,
  type GlobalPressureFrame,
  type GlobalPressureTrack,
  type GlobalWindVector,
  type RadarCoverageGeoJson
} from '../services/globalClouds';
import {
  GlobalFieldShaderLayer,
  sampleGridScalar,
  samplePressureTendency3h,
  type ShaderField
} from '../services/globalFieldShader';
import {
  dominantSatelliteAt,
  latestSatelliteHistory,
  latestSatelliteTimes,
  onSatelliteFrameIncomplete,
  oldestSatelliteTime,
  prefetchSatelliteViewport,
  primarySatelliteAt,
  registerSatelliteProtocol,
  satelliteListText,
  satellitesInBox,
  satelliteTileUrl,
  type SatChannel,
  type SatKey,
  type SatTimes
} from '../services/globalSatellite';
import {
  buildAdaptiveWindArrows,
  decodeWindUvImage,
  sampleWindUv,
  WindParticlesOverlay,
  type DecodedWindGrid
} from '../services/windParticlesLayer';
import {
  radarCoverageTileUrl,
  radarNowcastTileUrl,
  radarPastTileUrl,
  registerRadarProtocols
} from '../services/radarNowcast';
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
  pressureStops,
  singleSourceNotice,
  temperatureStops,
  windColourExpression,
  windStops
} from '../services/mapModelPlan';
import {
  cloudLegend,
  eumetsatDustRaster,
  fieldSourceLabel,
  fogLegend,
  globalAerosolRaster,
  globalDustLegend,
  gustsLegend,
  humidityLegend,
  jet250Legend,
  latestPolarDate,
  lightningRaster,
  observedFogRaster,
  polarSatelliteRaster,
  precipitationLegend,
  pressureColorLegend,
  ptypeLegend,
  radarLegend,
  satelliteRaster,
  temp850Legend,
  temperatureLegend,
  uvLegend,
  weatherRasterForField,
  z500Legend
} from '../services/weatherTileService';
import type { LegendBand, MapLegend, WeatherRasterLayer } from '../services/weatherTileService';
import {
  Coordinates,
  ForecastSource,
  Language,
  ModelRunTimes,
  TropicalCycloneFeature,
  WeatherMapField,
  WeatherModelKey
} from '../types';

interface Props {
  language: Language;
  location: Coordinates;
  forecastSource: ForecastSource;
  customBlendModels: WeatherModelKey[];
  modelRunTimes?: ModelRunTimes;
  reducedMotion?: boolean;
  onForecastSourceChange: (source: ForecastSource) => void;
  onLocationSelect: (location: Coordinates) => void;
  onUseCurrentLocation: () => void;
  locating: boolean;
}

type ProjectionMode = 'flat' | 'globe';
type FieldGroup = 'surface' | 'hazards' | 'upper';

const emptyFeatureCollection = {
  type: 'FeatureCollection' as const,
  features: []
};

const fieldOptions: Array<{
  key: WeatherMapField;
  group: FieldGroup;
  ar: string;
  en: string;
  icon: React.ReactNode;
}> = [
  { key: 'none', group: 'surface', ar: 'بدون حقل طقس', en: 'No weather field', icon: <FiMap /> },
  { key: 'temperature', group: 'surface', ar: 'الحرارة', en: 'Temperature', icon: <FiThermometer /> },
  { key: 'precipitation', group: 'surface', ar: 'الهطول', en: 'Precipitation', icon: <FiCloudRain /> },
  { key: 'clouds', group: 'surface', ar: 'الغيوم', en: 'Clouds', icon: <FiCloud /> },
  { key: 'wind', group: 'surface', ar: 'الرياح', en: 'Wind', icon: <FiWind /> },
  { key: 'gusts', group: 'surface', ar: 'هبّات الرياح', en: 'Wind gusts', icon: <FiNavigation /> },
  { key: 'humidity', group: 'surface', ar: 'الرطوبة', en: 'Humidity', icon: <FiDroplet /> },
  { key: 'pressure', group: 'surface', ar: 'الضغط', en: 'Pressure', icon: <FiActivity /> },
  { key: 'uv', group: 'surface', ar: 'الأشعة الساعية', en: 'Hourly UV', icon: <FiSun /> },
  { key: 'ptype', group: 'hazards', ar: 'نوع الهطول', en: 'Precip type', icon: <FiCloudSnow /> },
  { key: 'fog', group: 'hazards', ar: 'الضباب والرؤية', en: 'Fog & visibility', icon: <FiEye /> },
  { key: 'dust', group: 'hazards', ar: 'توقع الغبار الصحراوي', en: 'Dust forecast', icon: <FiWind /> },
  { key: 'aerosol', group: 'hazards', ar: 'توقع إجمالي الهباء', en: 'Total aerosol', icon: <FiCloud /> },
  { key: 'temp850', group: 'upper', ar: 'حرارة 850 هكتوباسكال', en: '850 hPa temp', icon: <FiThermometer /> },
  { key: 'z500', group: 'upper', ar: 'ارتفاع 500 هكتوباسكال', en: '500 hPa height', icon: <FiCompass /> },
  { key: 'jet250', group: 'upper', ar: 'التيار النفاث 250', en: '250 hPa jet', icon: <FiFastForward /> }
];

const jetArrowColourExpression = [
  'step',
  ['get', 'kn'],
  '#38BDF8',
  70, '#22C55E',
  90, '#FACC15',
  115, '#F97316',
  140, '#EF4444',
  165, '#D946EF',
  180, '#FFFFFF'
];

const isCompactMapViewport = () =>
  typeof window !== 'undefined'
  && window.matchMedia('(max-width: 780px), (hover: none) and (pointer: coarse)').matches;

/** Labels written «عربي / English» show only the active language (no mixed text in Arabic). */
const bandText = (label: string | undefined, language: Language) => {
  if (!label || !label.includes(' / ')) return label ?? '';
  const [ar, en] = label.split(' / ');
  return language === 'en' ? en : ar;
};

/** Formats concise ticks directly beneath the colour strip (5 ticks on mobile, 7 on desktop). */
function buildLegendTicks(bands: LegendBand[], maxTicks: number, language: Language): string[] {
  if (!bands.length) return [];
  const count = Math.min(bands.length, maxTicks);
  const indices: number[] = [];
  if (count <= 1) {
    indices.push(0);
  } else {
    for (let i = 0; i < count; i += 1) {
      indices.push(Math.round((i * (bands.length - 1)) / (count - 1)));
    }
  }
  const unique = [...new Set(indices)];
  return unique.map((idx, pos) => {
    const raw = bandText(bands[idx]?.label, language);
    if (bands.length <= 5 || !raw.includes(' – ')) return raw;
    const [start, end] = raw.split(' – ');
    return pos === unique.length - 1 ? end : start;
  });
}

const LegendStrip = ({
  bands,
  language,
  label,
  compactMode = false
}: {
  bands: LegendBand[];
  language: Language;
  label?: string;
  compactMode?: boolean;
}) => {
  const ticks = buildLegendTicks(bands, compactMode ? 5 : 7, language);
  return (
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
        {ticks.map((tick, idx) => (
          <span key={`${tick}-${idx}`}>{tick}</span>
        ))}
      </div>
    </div>
  );
};

const LegendBandList = ({ bands, language }: { bands: LegendBand[]; language: Language }) => (
  <div className="map-legend-band-list" dir="ltr">
    {bands.map((band, index) => (
      <span className="map-legend-band-item" key={`${band.label}-detail-${index}`}>
        <i aria-hidden="true" style={{ backgroundColor: band.color }} />
        <b>{bandText(band.label, language)}</b>
      </span>
    ))}
  </div>
);

const MapLegendCard = ({
  language,
  legend,
  note,
  title,
  extras,
  showRadarCoverageKey,
  showParticlesToggle,
  particlesActive,
  onToggleParticles,
  forceCollapseTick,
  onExpand
}: {
  language: Language;
  legend: MapLegend;
  note?: string;
  title: string;
  extras?: Array<{ title: string; legend: MapLegend }>;
  showRadarCoverageKey?: boolean;
  showParticlesToggle?: boolean;
  particlesActive?: boolean;
  onToggleParticles?: () => void;
  forceCollapseTick?: number;
  onExpand?: () => void;
}) => {
  const bands = legend.bands ?? [];
  const secondaryBands = legend.secondaryBands ?? [];
  const primaryLabel = language === 'ar' ? legend.primaryLabelAr : legend.primaryLabelEn;
  const secondaryLabel = language === 'ar' ? legend.secondaryLabelAr : legend.secondaryLabelEn;
  const unit = language === 'ar' ? legend.unitAr : legend.unitEn;
  const legendNote = language === 'ar' ? legend.noteAr : legend.noteEn;
  // On mobile phones, start collapsed so >80% of the live map stays unobscured, and sync cleanly on viewport resize.
  const [compact, setCompact] = useState(() => isCompactMapViewport());
  const [collapsed, setCollapsed] = useState(() => isCompactMapViewport());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 780px), (hover: none) and (pointer: coarse)');
    const syncViewport = () => {
      const mobile = mq.matches;
      setCompact(mobile);
      setCollapsed(mobile);
    };
    mq.addEventListener('change', syncViewport);
    return () => mq.removeEventListener('change', syncViewport);
  }, []);

  useEffect(() => {
    if (forceCollapseTick && forceCollapseTick > 0) {
      setCollapsed(true);
    }
  }, [forceCollapseTick]);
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
          {!collapsed && showParticlesToggle && onToggleParticles && (
            <button
              type="button"
              className={`map-legend-more${particlesActive ? ' active' : ''}`}
              aria-pressed={!!particlesActive}
              onClick={onToggleParticles}
            >
              <FiWind /> {language === 'ar' ? 'الجسيمات' : 'Flow'}
            </button>
          )}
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
            onClick={() => setCollapsed((c) => {
              const next = !c;
              if (!next) onExpand?.();
              return next;
            })}
          >
            {collapsed ? <FiChevronUp /> : <FiChevronDown />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          {showRadarCoverageKey && (
            <div className="map-radar-coverage-key">
              <span><i className="cov-inside" /> {language === 'ar' ? 'ضمن تغطية الرادار (واضح = لا مطر)' : 'Inside coverage (clear = no rain)'}</span>
              <span><i className="cov-outside" /> {language === 'ar' ? 'خارج تغطية الرادار (مخطّط)' : 'No radar coverage (hatched)'}</span>
            </div>
          )}

          {legend.kind === 'bands' && bands.length > 0 && (
            <>
              <LegendStrip bands={bands} language={language} label={primaryLabel} compactMode={isCompactMapViewport()} />
              {secondaryBands.length > 0 && (
                <LegendStrip bands={secondaryBands} language={language} label={secondaryLabel} compactMode={isCompactMapViewport()} />
              )}
              <details className="map-legend-details">
                <summary>
                  {language === 'ar' ? 'عرض جميع الفواصل الدقيقة' : 'Show all exact intervals'}
                </summary>
                {primaryLabel && <strong className="map-legend-detail-label">{primaryLabel}</strong>}
                <LegendBandList bands={bands} language={language} />
                {secondaryBands.length > 0 && (
                  <>
                    {secondaryLabel && <strong className="map-legend-detail-label">{secondaryLabel}</strong>}
                    <LegendBandList bands={secondaryBands} language={language} />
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
              <b>1015 hPa · L / H</b>
            </div>
          )}

          {(extras ?? []).map((extra, idx) => {
            const extraUnit = language === 'ar' ? extra.legend.unitAr : extra.legend.unitEn;
            const extraHeading = `${extra.title}${extraUnit ? ` (${extraUnit})` : ''}`;
            if (extra.legend.kind === 'bands' && (extra.legend.bands?.length ?? 0) > 0) {
              return (
                <div className="map-legend-extra-block" key={`${extra.title}-${idx}`}>
                  <LegendStrip bands={extra.legend.bands ?? []} language={language} label={extraHeading} compactMode={isCompactMapViewport()} />
                  {(extra.legend.secondaryBands?.length ?? 0) > 0 && (
                    <LegendStrip
                      bands={extra.legend.secondaryBands ?? []}
                      language={language}
                      label={language === 'ar' ? extra.legend.secondaryLabelAr : extra.legend.secondaryLabelEn}
                      compactMode={isCompactMapViewport()}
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
                    <b>1015 hPa · L / H</b>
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

// Just inside ±180°: MapLibre 5 throws on setMaxBounds with exactly ±180.
const WORLD_BOUNDS: [[number, number], [number, number]] = [[-179.99, -84.9], [179.99, 84.9]];
const MAX_MERCATOR_LAT = 85.051129;
const DEG_TO_RAD = Math.PI / 180;
let globeActive = false;
/**
 * Exact closed-form perspective inverse for MapLibre GL 5 Globe projection:
 * returns the zoom level at `latDeg` whose projected 3D sphere diameter equals
 * `diameterFraction * min(w, h)`. Including `cos(lat)` matches MapLibre GL 5's
 * pan handler (`Δz = log2(cos(newLat)/cos(oldLat))`) identically so panning toward
 * either pole keeps sphere size constant with ZERO unintended auto-zoom.
 */
function globeZoomForDiameter(
  map: { getContainer: () => HTMLElement; getCenter?: () => { lat: number } } | null | undefined,
  diameterFraction: number,
  latDeg = 0
): number {
  const box = map?.getContainer();
  const w = box?.clientWidth || 800;
  const h = box?.clientHeight || 600;
  const side = Math.min(w, h);
  const cam = 1.5 * h;
  const u = (0.5 * diameterFraction * side) / cam;
  const e = cam * u * (u + Math.sqrt(1 + u * u));
  const clampedLat = Math.min(MAX_MERCATOR_LAT, Math.abs(latDeg));
  const cosLat = Math.cos(clampedLat * DEG_TO_RAD);
  const z = Math.log2((2 * Math.PI * e * cosLat) / 512);
  return Number(Math.min(3, Math.max(-3.5, z)).toFixed(3));
}
function globeFitZoom(
  map?: { getContainer: () => HTMLElement; getCenter?: () => { lat: number } } | null,
  latDeg?: number
) {
  return globeZoomForDiameter(map, 0.84, latDeg ?? map?.getCenter?.().lat ?? 23);
}
function globeMinZoom(
  map?: { getContainer: () => HTMLElement; getCenter?: () => { lat: number } } | null,
  latDeg = 0
) {
  return globeZoomForDiameter(map, 0.76, latDeg);
}
function applyGlobeZoomConstraint(map: MapLibreMap) {
  const eqMinZ = globeMinZoom(map, 0);
  // Enforce the exact latitude-compensated visual diameter (`eqMinZ + log2(cos(lat))`)
  // first, then lower internal minZoom so polar panning to ±85° and zoom-out ('−') never lock.
  map.setTransformConstrain((lngLat, zoom) => {
    const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lngLat.lat));
    const latMinZ = eqMinZ + Math.log2(Math.cos(clampedLat * DEG_TO_RAD));
    const safeCenter = clampedLat === lngLat.lat
      ? lngLat
      : new (lngLat.constructor as new (lng: number, lat: number) => typeof lngLat)(lngLat.lng, clampedLat);
    return {
      center: safeCenter,
      zoom: Math.max(latMinZ, Math.min(map.getMaxZoom(), zoom))
    };
  });
  map.setMinZoom(-2);
  return globeMinZoom(map, map.getCenter().lat);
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

const DEFAULT_ICON_BOUNDS: [number, number, number, number] = [-23.5, 29.5, 62.5, 70.5];

type BlendParticipant = 'ecmwf' | 'gfs' | 'icon';

const isInsideIconEu = (center: { lat: number; lon: number }, manifest: CloudManifest | null): boolean => {
  const [minLon, minLat, maxLon, maxLat] = manifest?.iconBounds ?? DEFAULT_ICON_BOUNDS;
  return center.lon >= minLon && center.lon <= maxLon && center.lat >= minLat && center.lat <= maxLat;
};

const blendParticipantNames = (participants: BlendParticipant[]) =>
  participants.map((p) => (p === 'ecmwf' ? 'ECMWF' : p === 'gfs' ? 'GFS' : 'ICON-EU')).join(' + ');

const globalModelLabels = (
  model: GlobalModelKey,
  language: Language,
  participants?: BlendParticipant[]
) => {
  if (model === 'blend') {
    const list: BlendParticipant[] = participants?.length ? participants : ['ecmwf', 'gfs'];
    const joined = blendParticipantNames(list);
    if (list.length === 1 && list[0] === 'ecmwf') {
      return language === 'ar'
        ? { short: 'ECMWF الأوروبي', detail: 'النموذج الأوروبي ECMWF (IFS · دقة ~25 كم) للعالم كله' }
        : { short: 'ECMWF IFS', detail: 'European ECMWF model (IFS · ~25 km) covering the whole world' };
    }
    return language === 'ar'
      ? { short: `تجميع النماذج (${joined})`, detail: `متوسط النماذج المتوفرة فعليًا للمنطقة والوقت (${joined})` }
      : { short: `Multi-model blend (${joined})`, detail: `Mean of models with real data for active region & step (${joined})` };
  }
  if (model === 'gfs') {
    return language === 'ar'
      ? { short: 'نموذج GFS الأمريكي (NOAA)', detail: 'نموذج GFS الأمريكي (دقة ~25 كم) للعالم كله' }
      : { short: 'NOAA GFS model', detail: 'NOAA GFS global model (~25 km)' };
  }
  if (model === 'icon') {
    return language === 'ar'
      ? { short: 'نموذج ICON-EU الأوروبي (~7 كم فوق المتوسط وأوروبا)', detail: 'نموذج DWD ICON-EU عالي الدقة (~7 كم فوق الأردن وشرق المتوسط وأوروبا حتى +120 س)' }
      : { short: 'DWD ICON-EU (~7 km Levant/Europe)', detail: 'High-resolution DWD ICON-EU (~7 km over Jordan, East Med & Europe, up to +120 h)' };
  }
  return language === 'ar'
    ? { short: 'ECMWF الأوروبي', detail: 'النموذج الأوروبي ECMWF (IFS · دقة ~25 كم) للعالم كله' }
    : { short: 'ECMWF IFS', detail: 'European ECMWF model (IFS · ~25 km) covering the whole world' };
};

export default function WeatherMap({
  language,
  location,
  forecastSource,
  customBlendModels,
  modelRunTimes,
  reducedMotion = false,
  onForecastSourceChange,
  onLocationSelect,
  onUseCurrentLocation,
  locating
}: Props) {
  const t = translations[language];
  const containerRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const weatherFieldShaderRef = useRef<GlobalFieldShaderLayer | null>(null);
  const observedFogShaderRef = useRef<GlobalFieldShaderLayer | null>(null);
  const lightningCapeShaderRef = useRef<GlobalFieldShaderLayer | null>(null);
  const windParticlesRef = useRef<WindParticlesOverlay | null>(null);
  const prevShaderFieldRef = useRef<ShaderField | null>(null);
  const SAT_SLOT_SOURCES = ['satellite-source-0', 'satellite-source-1'] as const;
  const SAT_SLOT_LAYERS = ['satellite-layer-0', 'satellite-layer-1'] as const;
  const satActiveInfoRef = useRef<{
    frontSlot: 0 | 1 | null;
    frontUrl: string;
    frontChannel: SatChannel;
    pendingSlot: 0 | 1 | null;
    pendingUrl: string;
    pendingChannel: SatChannel;
    pendingSawTile: boolean;
    pendingErrorCount: number;
    pendingRetryCount: number;
    targetOpacity: number;
  }>({
    frontSlot: null,
    frontUrl: '',
    frontChannel: 'geocolour',
    pendingSlot: null,
    pendingUrl: '',
    pendingChannel: 'geocolour',
    pendingSawTile: false,
    pendingErrorCount: 0,
    pendingRetryCount: 0,
    targetOpacity: 0.82
  });
  const satRetryTimerRef = useRef<number | null>(null);
  const satRevealNotifyRef = useRef<(() => void) | null>(null);
  const satPrefetchAbortRef = useRef<AbortController | null>(null);
  const safeSatFrameIndexRef = useRef(0);
  // Keyed per `${channel}:${satKey}` so each satellite never regresses backward in time,
  // while panning back to Jordan immediately shows Meteosat-12's true time (never leaking Himawari-9).
  const monotonicLiveSatTimeRef = useRef<Record<string, string>>({});
  const projectionFlyPendingRef = useRef(false);
  const origWaterColorRef = useRef<unknown>(undefined);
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
  const [satChannel, setSatChannel] = useState<SatChannel>('geocolour');
  const [satHistory, setSatHistory] = useState<SatTimes[]>([]);
  // null = pinned to newest frame (`satHistory.length - 1`), so loading/channel switches never reset to oldest frame!
  const [satFrameIndex, setSatFrameIndex] = useState<number | null>(null);
  const [satLoopMode, setSatLoopMode] = useState(false);
  const [polarSatelliteEnabled, setPolarSatelliteEnabled] = useState(false);
  const [polarDate, setPolarDate] = useState('');
  const [satTilesLoading, setSatTilesLoading] = useState(false);
  const [satTileFailed, setSatTileFailed] = useState(false);
  const [centerSatKey, setCenterSatKey] = useState<SatKey>('mtg');
  const [regionalPressureZoom, setRegionalPressureZoom] = useState(true);
  const [observedDustEnabled, setObservedDustEnabled] = useState(false);
  const [observedFogEnabled, setObservedFogEnabled] = useState(false);
  const [pressureOverlayEnabled, setPressureOverlayEnabled] = useState(false);
  const [cyclonesEnabled, setCyclonesEnabled] = useState(false);
  const [lightningEnabled, setLightningEnabled] = useState(false);
  const [windParticlesEnabled, setWindParticlesEnabled] = useState(() => !reducedMotion);
  const [layersOpen, setLayersOpen] = useState(false);
  const [statusCollapsed, setStatusCollapsed] = useState(() => isCompactMapViewport());
  const [legendCollapseTick, setLegendCollapseTick] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 780px), (hover: none) and (pointer: coarse)');
    const syncViewport = () => setStatusCollapsed(mq.matches);
    mq.addEventListener('change', syncViewport);
    return () => mq.removeEventListener('change', syncViewport);
  }, []);
  const [overlaysHidden, setOverlaysHidden] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cssFullscreen, setCssFullscreen] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadingTileSources, setLoadingTileSources] = useState<string[]>([]);
  const [failedTileSources, setFailedTileSources] = useState<string[]>([]);
  const tileSourceStatsRef = useRef<Record<string, { loaded: number; errored: number }>>({});
  const [shaderFailed, setShaderFailed] = useState(false);
  const [shaderFieldLoading, setShaderFieldLoading] = useState(false);
  const [shaderLoadFailed, setShaderLoadFailed] = useState(false);
  const [forecastHourIndex, setForecastHourIndex] = useState(0);
  const [playSpeed, setPlaySpeed] = useState<1 | 2>(1);
  const [radarFrames, setRadarFrames] = useState<RadarFrame[]>([]);
  const [radarFrameIndex, setRadarFrameIndex] = useState(0);
  const [radarCoverage, setRadarCoverage] = useState<RadarCoverageGeoJson | null>(null);
  const [playing, setPlaying] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [pendingLocation, setPendingLocation] = useState<Coordinates | null>(null);
  const [selectedFieldReading, setSelectedFieldReading] = useState<{ text: string } | null>(null);
  const [mtgTimes, setMtgTimes] = useState<{ geo?: string; dust?: string; fog?: string; lightning?: string }>({});
  const [satTimes, setSatTimes] = useState<SatTimes>({});
  const [viewSats, setViewSats] = useState<SatKey[]>(['mtg']);
  const [grids, setGrids] = useState<GridState>({});
  const [cloudManifest, setCloudManifest] = useState<CloudManifest | null>(null);
  const [cloudManifestStatus, setCloudManifestStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [globalPressureData, setGlobalPressureData] = useState<{ run: string; key: string; frame: GlobalPressureFrame } | null>(null);
  const [pressureLoadFailedKey, setPressureLoadFailedKey] = useState('');
  const [globalPressureTracks, setGlobalPressureTracks] = useState<GlobalPressureTrack[]>([]);
  const [globalWindVectors, setGlobalWindVectors] = useState<{ run: string; key: string; vectors: GlobalWindVector[] } | null>(null);
  const [decodedWindGrid, setDecodedWindGrid] = useState<{ key: string; grid: DecodedWindGrid; isJet: boolean } | null>(null);
  const [viewportNonce, setViewportNonce] = useState(0);
  // Single live hourly wall-clock anchor shared by ALL map layers (including pressure & ptype).
  const [nowHourMs, setNowHourMs] = useState(() => mapNowHour(Date.now()));

  useEffect(() => {
    const syncClock = () => {
      const next = mapNowHour(Date.now());
      setNowHourMs((prev) => (prev === next ? prev : next));
    };
    const timer = window.setInterval(syncClock, 30000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') syncClock();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const selectedCoordinates = pendingLocation ?? location;
  const futureHours = useMemo(() => manifestForecastHours(cloudManifest, nowHourMs), [cloudManifest, nowHourMs]);
  const safeHourIndex = Math.min(forecastHourIndex, Math.max(0, futureHours.length - 1));
  const forecastHour = futureHours[safeHourIndex] ?? 0;

  useEffect(() => {
    if (forecastHourIndex >= futureHours.length && futureHours.length > 0) {
      setForecastHourIndex(futureHours.length - 1);
    }
  }, [forecastHourIndex, futureHours.length]);

  useEffect(() => {
    if (reducedMotion) setWindParticlesEnabled(false);
  }, [reducedMotion]);

  // Resolve requested global model from the forecast source selector:
  // blend/custom -> true multi-model mean ('blend'); ecmwf/gfs/icon -> native global shader grids!
  // gem/jma -> continue using Open-Meteo regional model grids.
  const requestedGlobalModel: GlobalModelKey | null =
    forecastSource === 'blend' || forecastSource === 'custom'
      ? 'blend'
      : forecastSource === 'ecmwf'
        ? 'ecmwf'
        : forecastSource === 'gfs'
          ? 'gfs'
          : forecastSource === 'icon'
            ? 'icon'
            : null;
  const effectiveGlobalModel: GlobalModelKey = requestedGlobalModel ?? 'ecmwf';

  const isGlobalModelSource = requestedGlobalModel !== null;
  const isSingleGlobalOnlyField =
    field === 'dust'
    || field === 'aerosol'
    || field === 'uv'
    || field === 'gusts'
    || field === 'ptype'
    || field === 'fog'
    || field === 'temp850'
    || field === 'z500'
    || field === 'jet250';
  const isGlobalCapableField =
    field === 'temperature'
    || field === 'precipitation'
    || field === 'wind'
    || field === 'humidity'
    || field === 'pressure'
    || (field === 'clouds' && forecastHour > 0)
    || isSingleGlobalOnlyField;

  const waitingForGlobalManifest = cloudManifestStatus === 'loading'
    && (isGlobalModelSource || isSingleGlobalOnlyField)
    && isGlobalCapableField;
  const waitingForGlobalCape = cloudManifestStatus === 'loading'
    && isGlobalModelSource
    && lightningEnabled
    && forecastHour > 0;

  const globalFieldBracket = cloudManifest
    ? cloudFrameBracket(cloudManifest, forecastHour, nowHourMs)
    : undefined;
  const globalFieldFrame = globalFieldBracket?.frame;

  const hasGlobalDust = field === 'dust' && !!globalFieldFrame?.gridC && !!globalFieldFrame?.hasDust;
  const hasGlobalAerosol = field === 'aerosol' && !!globalFieldFrame?.gridC && !!globalFieldFrame?.hasAerosol;
  const hasGlobalUv = field === 'uv' && !!globalFieldFrame?.gridC && (!!globalFieldFrame?.hasHourlyUv || !!globalFieldFrame?.uvDay);
  const hasGlobalPressureGrid = field === 'pressure' && !!gridFileForField(globalFieldFrame, 'pressure', effectiveGlobalModel);

  const shaderMainField: ShaderField | null =
    field === 'temperature'
    || field === 'precipitation'
    || field === 'wind'
    || field === 'gusts'
    || field === 'humidity'
    || (field === 'clouds' && forecastHour > 0)
    || field === 'ptype'
    || field === 'fog'
    || field === 'temp850'
    || field === 'z500'
    || field === 'jet250'
    || hasGlobalPressureGrid
    || hasGlobalDust
    || hasGlobalAerosol
    || hasGlobalUv
      ? field
      : null;

  const resolvedShaderGrid = shaderMainField
    ? gridFileForField(globalFieldFrame, shaderMainField, effectiveGlobalModel)
    : undefined;
  const resolvedNextShaderGrid =
    shaderMainField
    && shaderMainField !== 'ptype'
    && shaderMainField !== 'pressure'
    && globalFieldBracket?.nextFrame
    && globalFieldBracket.mix > 0.001
      ? gridFileForField(globalFieldBracket.nextFrame, shaderMainField, effectiveGlobalModel)
      : undefined;
  const globalNextGridFile =
    resolvedNextShaderGrid && resolvedNextShaderGrid.file !== resolvedShaderGrid?.file
      ? resolvedNextShaderGrid.file
      : undefined;
  const globalFieldTimeMix = globalNextGridFile && globalFieldBracket ? globalFieldBracket.mix : 0;
  const globalFieldValidIso =
    globalFieldBracket
      ? (field === 'pressure' || field === 'ptype' || !globalNextGridFile
        ? globalFieldBracket.frame.valid
        : globalFieldBracket.validIso)
      : undefined;

  const resolvedPressureFile = resolvePressureFile(globalFieldFrame, effectiveGlobalModel);

  const globalFieldFile = (() => {
    if (!globalFieldFrame) return undefined;
    if (field === 'pressure') return resolvedPressureFile;
    if (resolvedShaderGrid) return resolvedShaderGrid.file;
    if (field === 'clouds') return forecastHour > 0 ? globalFieldFrame.file : undefined;
    if (field === 'temperature') return globalFieldFrame.t2m;
    if (field === 'precipitation') return globalFieldFrame.rain;
    if (field === 'wind') return globalFieldFrame.wind;
    if (field === 'humidity') return globalFieldFrame.rh;
    return undefined;
  })();

  const globalCloudBase = field === 'clouds' && forecastHour > 0 && cloudManifest
    ? cloudFrameFor(cloudManifest, forecastHour, nowHourMs)
    : undefined;

  const useGlobalFieldDirect = (!!globalFieldFile && isGlobalModelSource) || isSingleGlobalOnlyField && !!globalFieldFile;

  /** Fields the regional Open-Meteo grid drives (GEM / JMA or fallback if global manifest fails). */
  const gridField: GridField | null = !useGlobalFieldDirect && !waitingForGlobalManifest
    && (field === 'temperature' || field === 'precipitation' || field === 'wind'
      || field === 'humidity' || field === 'pressure' || (field === 'clouds' && forecastHour > 0))
    ? field
    : null;
  const fieldPlan = useMemo<FieldPlan | null>(
    () => gridField ? planField(gridField, forecastHour, forecastSource, grids, nowHourMs) : null,
    [forecastHour, forecastSource, gridField, grids, nowHourMs]
  );
  const useGlobalFieldFallback = !useGlobalFieldDirect
    && !!globalFieldFile
    && !!fieldPlan
    && (fieldPlan.type === 'unavailable' || (fieldPlan.type === 'dwd' && forecastSource !== 'icon'));
  const useGlobalField = useGlobalFieldDirect || useGlobalFieldFallback;
  const useGlobalPressure = useGlobalField && field === 'pressure' && !!resolvedPressureFile;
  const showGlobalPressureIsobars = useGlobalPressure || (pressureOverlayEnabled && !!resolvedPressureFile);
  const needsZ500Contours = field === 'z500' && !!resolvedPressureFile;
  const useGlobalWind = useGlobalField && (field === 'wind' || field === 'gusts' || field === 'jet250' || field === 'pressure');

  const globalCapeFrame = cloudManifest && lightningEnabled && forecastHour > 0
    ? cloudFrameFor(cloudManifest, forecastHour, nowHourMs)
    : undefined;
  const resolvedCapeGrid = gridFileForField(globalCapeFrame, 'cape', effectiveGlobalModel);
  const useGlobalCapeDirect = !!(resolvedCapeGrid || globalCapeFrame?.cape) && isGlobalModelSource;
  const capePlan = useMemo<FieldPlan | null>(
    () => lightningEnabled && forecastHour > 0 && !useGlobalCapeDirect && !waitingForGlobalCape
      ? planField('cape', forecastHour, forecastSource, grids, nowHourMs)
      : null,
    [forecastHour, forecastSource, grids, lightningEnabled, nowHourMs, useGlobalCapeDirect, waitingForGlobalCape]
  );
  const useGlobalCape = useGlobalCapeDirect
    || (!!(resolvedCapeGrid || globalCapeFrame?.cape) && (!capePlan || capePlan.type === 'unavailable'));

  const globalGridFile = useGlobalField && resolvedShaderGrid ? resolvedShaderGrid.file : undefined;
  const viewCenter = useMemo(() => {
    void viewportNonce;
    const c = mapRef.current?.getCenter();
    return c ? { lat: c.lat, lon: c.lng } : { lat: location.lat, lon: location.lon };
  }, [location.lat, location.lon, viewportNonce]);
  const inIconDomain = isInsideIconEu(viewCenter, cloudManifest);

  const rawActualGlobalModel: GlobalModelKey = resolvedShaderGrid?.actualModel
    ?? (field === 'pressure'
      ? (effectiveGlobalModel === 'blend' && globalFieldFrame?.blendMsl
        ? 'blend'
        : effectiveGlobalModel === 'gfs' && globalFieldFrame?.gfsMsl
          ? 'gfs'
          : effectiveGlobalModel === 'icon' && globalFieldFrame?.iconMsl
            ? 'icon'
            : 'ecmwf')
      : effectiveGlobalModel);

  // Outside ICON-EU's real geographic domain, ICON grids blend smoothly into ECMWF + GFS; report the true drawn source.
  const iconOutsideDomain = rawActualGlobalModel === 'icon' && !inIconDomain;
  const actualGlobalModel: GlobalModelKey = iconOutsideDomain ? 'blend' : rawActualGlobalModel;

  const blendParticipants = useMemo<BlendParticipant[]>(() => {
    if (!globalFieldFrame) return ['ecmwf'];
    const parts: BlendParticipant[] = ['ecmwf'];
    const hasGfs =
      field === 'temperature' || field === 'humidity' || field === 'clouds'
        ? !!globalFieldFrame.gfsA
        : field === 'precipitation' || field === 'wind'
          ? !!globalFieldFrame.gfsB
          : field === 'temp850' || field === 'z500' || field === 'jet250'
            ? !!globalFieldFrame.gfsD
            : field === 'gusts' || field === 'ptype'
              ? !!globalFieldFrame.gfsE
              : field === 'pressure'
                ? !!globalFieldFrame.gfsMsl
                : false;
    if (hasGfs) parts.push('gfs');
    const hasIcon =
      inIconDomain && (
        field === 'temperature' || field === 'humidity' || field === 'clouds'
          ? !!globalFieldFrame.iconA
          : field === 'precipitation' || field === 'wind'
            ? !!globalFieldFrame.iconB
            : field === 'pressure'
              ? (!!globalFieldFrame.iconMsl || (!!globalFieldFrame.iconA && !!globalFieldFrame.blendMsl))
              : false
      );
    if (hasIcon) parts.push('icon');
    return parts;
  }, [field, globalFieldFrame, inIconDomain]);

  const useShaderField = !shaderFailed && !!globalGridFile && !!cloudManifest && !!shaderMainField;
  const useShaderCape = !shaderFailed && useGlobalCape && !!cloudManifest && !!resolvedCapeGrid;

  /** Global multi-model shader/static layer, DWD tiles, or satellite observation for the field. */
  const tileRaster = useMemo<WeatherRasterLayer | null>(
    () => {
      if (field === 'none') return null;
      if (useGlobalField && globalFieldFrame && globalFieldFile && cloudManifest) {
        const coords = cloudImageCoordinates(cloudManifest);
        const mLabel = globalModelLabels(actualGlobalModel, language, blendParticipants);
        const runForModel =
          actualGlobalModel === 'gfs'
            ? (modelRunTimes?.gfs ?? cloudManifest.gfsRun ?? cloudManifest.run)
            : actualGlobalModel === 'icon'
              ? (modelRunTimes?.icon ?? cloudManifest.iconRun ?? cloudManifest.run)
              : (modelRunTimes?.ecmwf ?? cloudManifest.run);
        const commonGlobal = {
          attribution: actualGlobalModel === 'blend'
            ? blendParticipantNames(blendParticipants)
            : actualGlobalModel === 'gfs'
              ? 'NOAA GFS 0.25° Open Data'
              : actualGlobalModel === 'icon'
                ? 'DWD ICON-EU 0.0625° (~7 km)'
                : 'ECMWF open data (CC-BY 4.0) · IFS 0.25°',
          gridVariable: undefined,
          gridModel: actualGlobalModel,
          maxZoom: 10,
          runTime: runForModel,
          supportsForecast: true,
          tileSize: 512,
          tileUrl: '',
          validTime: globalFieldValidIso ?? globalFieldFrame.valid
        };

        if (field === 'clouds') {
          return {
            ...commonGlobal,
            labelAr: `توقع غطاء الغيوم · ${mLabel.short}`,
            labelEn: `Cloud-cover forecast · ${mLabel.short}`,
            legend: cloudLegend,
            noteAr: `${mLabel.detail} · للغيوم الحقيقية المرصودة الآن اختر «الآن»`,
            noteEn: `${mLabel.detail} · pick "Now" for live satellite clouds`,
            imageUrl: globalFieldFrame.file ? cloudFrameUrl(cloudManifest, globalFieldFrame) : undefined,
            imageCoordinates: coords,
            opacity: 0.84,
            timeKind: 'instant'
          };
        }
        if (field === 'temperature') {
          return {
            ...commonGlobal,
            labelAr: `حرارة على ارتفاع 2 م · ${mLabel.short}`,
            labelEn: `2 m temperature · ${mLabel.short}`,
            legend: temperatureLegend,
            noteAr: mLabel.detail,
            noteEn: mLabel.detail,
            imageUrl: globalFieldFrame.t2m ? globalFileUrl(cloudManifest, globalFieldFrame.t2m) : undefined,
            imageCoordinates: coords,
            opacity: 0.78,
            timeKind: 'instant'
          };
        }
        if (field === 'precipitation') {
          const endMs = Date.parse(globalFieldValidIso ?? globalFieldFrame.valid);
          const windowStart = Number.isFinite(endMs)
            ? new Date(endMs - 6 * 3600000).toISOString()
            : undefined;
          return {
            ...commonGlobal,
            labelAr: `مجموع المطر كل 6 ساعات · ${mLabel.short}`,
            labelEn: `6-hour rain total · ${mLabel.short}`,
            legend: precipitationLegend,
            noteAr: mLabel.detail,
            noteEn: mLabel.detail,
            imageUrl: globalFieldFrame.rain ? globalFileUrl(cloudManifest, globalFieldFrame.rain) : undefined,
            imageCoordinates: coords,
            opacity: 0.78,
            timeKind: 'window6h',
            windowStart
          };
        }
        if (field === 'wind') {
          return {
            ...commonGlobal,
            labelAr: `رياح على ارتفاع 10 م · ${mLabel.short}`,
            labelEn: `10 m wind · ${mLabel.short}`,
            legend: gridWindLegend,
            noteAr: language === 'ar'
              ? `${mLabel.detail} · الجسيمات والأسهم التفاعلية تُظهر اتجاه الريح`
              : `${mLabel.detail} · streamlines and arrows show wind direction`,
            noteEn: `${mLabel.detail} · streamlines and arrows show wind direction`,
            imageUrl: globalFieldFrame.wind ? globalFileUrl(cloudManifest, globalFieldFrame.wind) : undefined,
            imageCoordinates: coords,
            opacity: 0.64,
            timeKind: 'instant'
          };
        }
        if (field === 'gusts') {
          return {
            ...commonGlobal,
            labelAr: `هبّات الرياح 10 م · ${mLabel.short}`,
            labelEn: `10 m wind gusts · ${mLabel.short}`,
            legend: gustsLegend,
            noteAr: mLabel.detail,
            noteEn: mLabel.detail,
            opacity: 0.76,
            timeKind: 'instant'
          };
        }
        if (field === 'humidity') {
          return {
            ...commonGlobal,
            labelAr: `الرطوبة النسبية 2 م · ${mLabel.short}`,
            labelEn: `2 m relative humidity · ${mLabel.short}`,
            legend: humidityLegend,
            noteAr: mLabel.detail,
            noteEn: mLabel.detail,
            imageUrl: globalFieldFrame.rh ? globalFileUrl(cloudManifest, globalFieldFrame.rh) : undefined,
            imageCoordinates: coords,
            opacity: 0.76,
            timeKind: 'instant'
          };
        }
        if (field === 'pressure') {
          return {
            ...commonGlobal,
            labelAr: `الضغط عند سطح البحر ومسارات المنخفضات · ${mLabel.short}`,
            labelEn: `Sea-level pressure & storm tracks · ${mLabel.short}`,
            legend: pressureColorLegend,
            noteAr: mLabel.detail,
            noteEn: mLabel.detail,
            opacity: 0.68,
            timeKind: 'instant'
          };
        }
        if (field === 'ptype') {
          return {
            ...commonGlobal,
            labelAr: `نوع الهطول السطحي · ${mLabel.short}`,
            labelEn: `Surface precipitation type · ${mLabel.short}`,
            legend: ptypeLegend,
            noteAr: language === 'ar' ? 'يميز المطر عن الثلج والمطر المتجمد والبرد' : 'Distinguishes rain, snow, mix, freezing rain and ice',
            noteEn: 'Distinguishes rain, snow, mix, freezing rain and ice',
            opacity: 0.84,
            timeKind: 'instant'
          };
        }
        if (field === 'fog') {
          return {
            ...commonGlobal,
            attribution: 'NOAA GFS 0.25° · Surface visibility',
            labelAr: 'توقع الضباب ومدى الرؤية الأفقية · NOAA GFS',
            labelEn: 'Fog & horizontal visibility forecast · NOAA GFS',
            legend: fogLegend,
            noteAr: language === 'ar' ? 'الأصفر = ضباب كثيف (رؤية < 1 كم) · لرصد الضباب الحقيقي الآن فعّل «رصد الضباب بالقمر الصناعي»' : 'Yellow = dense fog (< 1 km) · toggle satellite fog under Observations for live view',
            noteEn: 'Yellow = dense fog (< 1 km) · toggle satellite fog under Observations for live view',
            opacity: 0.82,
            runTime: cloudManifest.gfsRun ?? cloudManifest.run,
            timeKind: 'instant'
          };
        }
        if (field === 'temp850') {
          return {
            ...commonGlobal,
            labelAr: `حرارة 850 هكتوباسكال (ارتفاع ~1.5 كم) · ${mLabel.short}`,
            labelEn: `850 hPa temperature (~1.5 km) · ${mLabel.short}`,
            legend: temp850Legend,
            noteAr: language === 'ar' ? 'مفتاح تتبّع الكتل القطبية وفرص الثلوج على المرتفعات' : 'Key layer for cold air masses and mountain snowfall potential',
            noteEn: 'Key layer for cold air masses and mountain snowfall potential',
            opacity: 0.78,
            timeKind: 'instant'
          };
        }
        if (field === 'z500') {
          return {
            ...commonGlobal,
            labelAr: `ارتفاع الجهد 500 هكتوباسكال (خطوط كل 6 ديكامتر) · ${mLabel.short}`,
            labelEn: `500 hPa geopotential height (6 dam contours) · ${mLabel.short}`,
            legend: z500Legend,
            noteAr: language === 'ar' ? 'الأخاديد العلوية والأحواض الباردة التي تقود المنخفضات السطحية' : 'Upper troughs and ridges steering surface weather systems',
            noteEn: 'Upper troughs and ridges steering surface weather systems',
            opacity: 0.74,
            timeKind: 'instant'
          };
        }
        if (field === 'jet250') {
          return {
            ...commonGlobal,
            labelAr: `التيار النفاث العلوي 250 هكتوباسكال · ${mLabel.short}`,
            labelEn: `250 hPa upper jet stream · ${mLabel.short}`,
            legend: jet250Legend,
            noteAr: language === 'ar' ? 'رياح التروبوبوز (~10 كم) مع جسيمات وأسهم الاتجاه' : 'Tropopause-level winds (~10 km) with streamlines and direction arrows',
            noteEn: 'Tropopause-level winds (~10 km) with streamlines and direction arrows',
            opacity: 0.8,
            timeKind: 'instant'
          };
        }
        if (field === 'dust' && hasGlobalDust) {
          return {
            ...commonGlobal,
            attribution: 'NOAA GEFS-Aerosols · 0.25° global',
            gridModel: undefined,
            labelAr: 'توقع الغبار الصحراوي العالمي · NOAA GEFS · دقة 0.25°',
            labelEn: 'Global mineral dust forecast · NOAA GEFS · 0.25°',
            legend: globalDustLegend,
            noteAr: 'توقع رقمي للغبار الصحراوي فقط (AOD 550 نانومتر) · للرصد الحقيقي المباشر فعّل «رصد الغبار بالقمر الصناعي»',
            noteEn: 'Numerical mineral dust forecast (AOD 550 nm) · enable Observed Dust under Observations for live satellite dust',
            opacity: 0.76,
            runTime: cloudManifest.gefsRun,
            timeKind: 'instant',
            validTime: globalFieldValidIso ?? globalFieldFrame.valid
          };
        }
        if (field === 'aerosol' && hasGlobalAerosol) {
          return globalAerosolRaster(cloudManifest.gefsRun, globalFieldValidIso ?? globalFieldFrame.valid);
        }
        if (field === 'uv' && hasGlobalUv) {
          const isHourly = !!globalFieldFrame.hasHourlyUv;
          return {
            ...commonGlobal,
            attribution: isHourly ? 'NOAA GFS / DWD · Hourly UV 0.25°' : 'DWD Open Data · UVI_Global_CL (0.25°)',
            gridModel: undefined,
            labelAr: isHourly
              ? 'مؤشر الأشعة فوق البنفسجية الساعي (معدّل بالغيوم والليل) · عالمي'
              : 'الأرصاد الألمانية · أعلى مؤشر أشعة فوق بنفسجية باليوم · عالمي',
            labelEn: isHourly
              ? 'Hourly UV index (cloud & night adjusted) · global'
              : 'DWD · daily maximum UV index · global',
            legend: uvLegend,
            noteAr: isHourly
              ? 'يتغير مع كل خطوة زمنية حسب ارتفاع الشمس والغطاء السحابي — ويصبح 0 تلقائيًا في مناطق الليل'
              : 'أعلى قيمة في اليوم (وقت الظهر) بدقة 0.25° للعالم كله',
            noteEn: isHourly
              ? 'Updates every step by solar elevation and cloud cover — automatically 0 at night'
              : 'Daily maximum UV index (around noon) at 0.25° globally',
            opacity: 0.74,
            runTime: isHourly ? (cloudManifest.gfsRun ?? cloudManifest.run) : undefined,
            timeKind: isHourly ? 'instant' : 'daily',
            validTime: isHourly ? (globalFieldValidIso ?? globalFieldFrame.valid) : `${globalFieldFrame.uvDay}T12:00:00Z`
          };
        }
      }
      if (waitingForGlobalManifest) return null;
      if (!fieldPlan) return weatherRasterForField(field, forecastHour, mtgTimes.dust, 'default', nowHourMs);
      if (fieldPlan.type === 'dwd') return weatherRasterForField(field, forecastHour, mtgTimes.dust, fieldPlan.variant, nowHourMs);
      return null;
    },
    [
      actualGlobalModel,
      blendParticipants,
      cloudManifest,
      field,
      fieldPlan,
      forecastHour,
      globalFieldFile,
      globalFieldFrame,
      globalFieldValidIso,
      hasGlobalAerosol,
      hasGlobalDust,
      hasGlobalUv,
      language,
      modelRunTimes,
      mtgTimes.dust,
      nowHourMs,
      useGlobalField,
      waitingForGlobalManifest
    ]
  );

  /** Regional Open-Meteo grid layer (for GEM / JMA). */
  const gridLayer = useMemo<WeatherRasterLayer | null>(() => {
    if (!gridField || !fieldPlan || (fieldPlan.type !== 'grid' && fieldPlan.type !== 'loading')) return null;
    const model = fieldPlan.model;
    const grid = fieldPlan.type === 'grid' ? fieldPlan.grid : undefined;
    const hour = forecastHour;
    const window = grid && gridField === 'precipitation' ? rainWindow(grid, hour, nowHourMs) : null;
    const validTime = grid && fieldPlan.type === 'grid'
      ? `${grid.times[fieldPlan.t]}:00Z`
      : new Date(mapStepTime(Math.round(hour), nowHourMs)).toISOString();
    const legend: MapLegend = gridField === 'pressure'
      ? pressureColorLegend
      : gridLegends[gridField];
    const insetWorld = gridField === 'clouds' && !!globalCloudBase && model !== 'ecmwf';
    const noteAr = insetWorld
      ? `داخل الشرق الأوسط من ${GRID_MODELS[model].ar}، وباقي العالم من ECMWF`
      : gridField === 'pressure'
        ? 'مرسومة لمنطقة الشرق الأوسط (من ليبيا لإيران ومن اليمن لتركيا)'
        : `داخل الشرق الأوسط من ${GRID_MODELS[model].ar}، وباقي العالم من النموذج العالمي`;
    const noteEn = insetWorld
      ? `Middle East from ${GRID_MODELS[model].en}, rest of the world from ECMWF`
      : gridField === 'pressure'
        ? 'Drawn for the Middle East (Libya to Iran, Yemen to Turkey)'
        : `Middle East from ${GRID_MODELS[model].en}, rest of the world from the global model`;
    return {
      attribution: `Open-Meteo · ${GRID_MODELS[model].en}`,
      gridModel: model,
      labelAr: gridSourceLabel(gridField, model, 'ar') + (insetWorld ? ' · باقي العالم: ECMWF' : ''),
      labelEn: gridSourceLabel(gridField, model, 'en') + (insetWorld ? ' · rest of the world: ECMWF' : ''),
      legend,
      maxZoom: 10,
      noteAr,
      noteEn,
      opacity: gridField === 'clouds' ? 0.85 : gridField === 'wind' ? 0.55 : gridField === 'pressure' ? 0.68 : gridField === 'precipitation' ? 0.74 : 0.78,
      runTime: grid?.runTime,
      supportsForecast: true,
      tileSize: 512,
      tileUrl: '',
      timeKind: gridField === 'precipitation' ? 'window6h' : 'instant',
      validTime: window ? window.windowEnd : gridField === 'precipitation' ? undefined : validTime,
      windowStart: window?.windowStart
    };
  }, [fieldPlan, forecastHour, globalCloudBase, gridField, nowHourMs]);

  const fieldRaster = tileRaster ?? gridLayer;
  const outsideRaster = useMemo(
    () => gridLayer && (gridField === 'temperature' || gridField === 'precipitation' || gridField === 'wind')
      ? weatherRasterForField(gridField, forecastHour, mtgTimes.dust, 'default', nowHourMs)
      : null,
    [forecastHour, gridField, gridLayer, mtgTimes.dust, nowHourMs]
  );

  // Live multi-satellite observation overlays (4-sat Dust RGB, 2-sat Fog RGB).
  const effectiveDustTime = mtgTimes.dust ?? mtgTimes.geo;
  const effectiveFogTime = mtgTimes.fog ?? mtgTimes.geo;
  const dustSatTimes = useMemo<SatTimes>(
    () => ({ ...satTimes, ...(effectiveDustTime ? { mtg: effectiveDustTime } : {}) }),
    [effectiveDustTime, satTimes]
  );
  const fogSatTimes = useMemo<SatTimes>(
    () => ({ ...satTimes, ...(effectiveFogTime ? { mtg: effectiveFogTime } : {}) }),
    [effectiveFogTime, satTimes]
  );
  const currentObservedDustRaster = useMemo(() => eumetsatDustRaster(dustSatTimes), [dustSatTimes]);
  const currentObservedFogRaster = useMemo(() => observedFogRaster(fogSatTimes), [fogSatTimes]);

  // Active satellite frame (supports exact 2-hour 7-frame animation loop across GeoColour / IR / Water Vapor).
  const safeSatFrameIndex = satHistory.length
    ? (satFrameIndex === null ? satHistory.length - 1 : Math.min(Math.max(0, satFrameIndex), satHistory.length - 1))
    : 0;
  safeSatFrameIndexRef.current = safeSatFrameIndex;
  const isLatestSatFrame = !satHistory.length || safeSatFrameIndex === satHistory.length - 1;
  const activeLoopSatTimes: SatTimes = satHistory.length
    ? satHistory[safeSatFrameIndex]
    : satTimes;

  const satLoopEligible = satelliteEnabled && !radarEnabled && satHistory.length > 1;
  const satLoopActive = satLoopEligible && (field === 'none' || satLoopMode);

  const needsGeo = satelliteEnabled || (field === 'clouds' && forecastHour === 0) || layersOpen;
  const satCloudsNow = field === 'clouds' && forecastHour === 0;
  const needsSatTimes = satelliteEnabled || satCloudsNow || observedDustEnabled || observedFogEnabled;
  const needsDustMtg = observedDustEnabled || (field === 'dust' && !hasGlobalDust) || layersOpen;
  const needsFogMtg = observedFogEnabled || layersOpen;
  const needsLightning = (lightningEnabled && forecastHour === 0) || layersOpen;

  useEffect(() => {
    languageRef.current = language;
    onLocationSelectRef.current = onLocationSelect;
  }, [language, onLocationSelect]);

  // Initialize MapLibre GL map once.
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
        registerRadarProtocols(maplibregl);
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
          renderWorldCopies: false,
          attributionControl: false,
          fadeDuration: isCompactMapViewport() ? 0 : 300,
          canvasContextAttributes: { antialias: true }
        });
        mapRef.current = map;
        if ((window as unknown as { __mapdebug?: boolean }).__mapdebug) {
          (window as unknown as { __map?: unknown }).__map = map;
        }
        resizeObserver = new ResizeObserver(() => {
          map?.resize();
          if (map) fitWorldZoom(map);
          if (map && globeActive) {
            const minZ = applyGlobeZoomConstraint(map);
            if (map.getZoom() < minZ) map.jumpTo({ zoom: minZ });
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
          containerRef.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');

          // Save original water fill colour so precipitation mode can darken sea water cleanly.
          if (map.getLayer('water')) {
            origWaterColorRef.current = map.getPaintProperty('water', 'fill-color');
          }

          const labelBefore = firstBaseLabelLayer(map);
          const observedFogShader = new GlobalFieldShaderLayer({
            id: 'observed-fog-global-shader'
          });
          const fieldShader = new GlobalFieldShaderLayer({
            id: 'weather-field-shader',
            onFailed: () => setShaderFailed(true)
          });
          const capeShader = new GlobalFieldShaderLayer({
            id: 'lightning-cape-shader',
            onFailed: () => setShaderFailed(true)
          });
          observedFogShaderRef.current = observedFogShader;
          weatherFieldShaderRef.current = fieldShader;
          lightningCapeShaderRef.current = capeShader;
          map.addLayer(observedFogShader, labelBefore);
          map.addLayer(fieldShader, labelBefore);
          map.addLayer(capeShader, labelBefore);

          // Animated streamline particles overlay synchronized to Flat & 3D Globe.
          windParticlesRef.current = new WindParticlesOverlay(map, isCompactMapViewport());

          // Clean Natural Earth 50m coastline overlay (pure land coastlines — ZERO 85.05°N North Pole
          // circle and ZERO ±180° tile seam lines that appeared when stroking OpenMapTiles `water`!).
          const coastlinesUrl = `${import.meta.env.BASE_URL}coastlines.json`;
          map.addSource('weather-coastlines', {
            type: 'geojson',
            data: coastlinesUrl
          });
          map.addLayer({
            id: 'weather-coastline-halo',
            type: 'line',
            source: 'weather-coastlines',
            layout: { visibility: 'visible', 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': '#ffffff',
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.22, 5, 0.34, 9, 0.38],
              'line-width': ['interpolate', ['linear'], ['zoom'], 1, 1.3, 5, 2.0, 9, 2.4]
            }
          }, labelBefore);
          map.addLayer({
            id: 'weather-coastline-outline',
            type: 'line',
            source: 'weather-coastlines',
            layout: { visibility: 'visible', 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': '#13283c',
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.56, 5, 0.76, 9, 0.85],
              'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.65, 5, 1.0, 9, 1.3]
            }
          }, labelBefore);

          // Static global radar coverage perimeter (0 RainViewer API calls).
          map.addSource('radar-coverage', { type: 'geojson', data: emptyFeatureCollection });
          map.addLayer({
            id: 'radar-coverage-outline',
            type: 'line',
            source: 'radar-coverage',
            layout: { visibility: 'none' },
            paint: {
              'line-color': '#38bdf8',
              'line-width': 1.15,
              'line-dasharray': [3, 2],
              'line-opacity': 0.55
            }
          }, labelBefore);

          const syncZoomStates = () => {
            if (!map) return;
            const z = map.getZoom();
            const reg = z >= 3.2;
            setRegionalPressureZoom((prev) => (prev === reg ? prev : reg));
            setViewportNonce((n) => n + 1);
          };
          map.on('zoomend', syncZoomStates);
          map.on('moveend', () => setViewportNonce((n) => n + 1));
          syncZoomStates();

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

          // Pressure H/L markers: allow-overlap = true so H/L NEVER hide behind city labels!
          map.addSource('pressure-centres', {
            type: 'geojson',
            data: emptyFeatureCollection,
            attribution: 'ECMWF / GFS'
          });
          map.addLayer({
            id: 'pressure-centres-label',
            type: 'symbol',
            source: 'pressure-centres',
            layout: {
              visibility: 'none',
              'text-field': ['get', 'label'],
              'text-size': 15,
              'text-allow-overlap': true,
              'text-ignore-placement': false,
              'symbol-sort-key': ['match', ['get', 'tier'], 'major', 0, 1],
              'text-padding': 2,
              'text-font': ['Noto Sans Bold']
            },
            paint: {
              'text-color': ['match', ['get', 'kind'], 'low', '#ff3b3b', '#2f7bff'],
              'text-halo-color': '#ffffff',
              'text-halo-width': 2.2
            }
          });

          // 500 hPa geopotential height contours (6-dam intervals, e.g. 552, 564, 576).
          map.addSource('z500-contours', { type: 'geojson', data: emptyFeatureCollection });
          map.addLayer({
            id: 'z500-contours-casing',
            type: 'line',
            source: 'z500-contours',
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#0b1929', 'line-width': 3.2, 'line-opacity': 0.55 }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'z500-contours-line',
            type: 'line',
            source: 'z500-contours',
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#f8fafc', 'line-width': 1.65 }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'z500-contours-label',
            type: 'symbol',
            source: 'z500-contours',
            layout: {
              visibility: 'none',
              'symbol-placement': 'line',
              'symbol-spacing': 260,
              'text-field': ['concat', ['to-string', ['get', 'dam']], ' dam'],
              'text-font': ['Noto Sans Bold'],
              'text-size': 11,
              'text-keep-upright': true
            },
            paint: { 'text-color': '#ffffff', 'text-halo-color': '#0c1f33', 'text-halo-width': 2.2 }
          }, 'pressure-centres-label');

          // Wind / Jet arrows (zoom-adaptive density!).
          map.addImage('grid-arrow-icon', createArrowIcon(), { pixelRatio: 2, sdf: true });
          map.addSource('grid-wind', { type: 'geojson', data: emptyFeatureCollection });
          map.addLayer({
            id: 'grid-wind-arrows',
            type: 'symbol',
            source: 'grid-wind',
            layout: {
              visibility: 'none',
              'icon-image': 'grid-arrow-icon',
              'icon-size': ['interpolate', ['linear'], ['get', 'kn'], 0, 0.52, 20, 0.82, 50, 1.12],
              'icon-rotate': ['get', 'to'],
              'icon-rotation-alignment': 'map',
              'icon-allow-overlap': false,
              'icon-ignore-placement': false,
              'icon-padding': 4
            },
            paint: {
              'icon-color': windColourExpression as never,
              'icon-halo-color': '#0b2236',
              'icon-halo-width': 1.2
            }
          }, 'pressure-centres-label');

          map.addSource('isobars', { type: 'geojson', data: emptyFeatureCollection });
          // Major isobars (every 4 hPa) — crisp across all zoom levels on both Flat and 3D Globe.
          map.addLayer({
            id: 'isobars-casing',
            type: 'line',
            source: 'isobars',
            filter: ['==', ['%', ['get', 'hPa'], 4], 0],
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#0f1f30', 'line-width': 3.2, 'line-opacity': 0.62 }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'isobars-line',
            type: 'line',
            source: 'isobars',
            filter: ['==', ['%', ['get', 'hPa'], 4], 0],
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: { 'line-color': '#ffffff', 'line-width': 1.65, 'line-opacity': 0.95 }
          }, 'pressure-centres-label');
          map.addLayer({
            id: 'isobars-label',
            type: 'symbol',
            source: 'isobars',
            filter: ['==', ['%', ['get', 'hPa'], 4], 0],
            layout: {
              visibility: 'none',
              'symbol-placement': 'line',
              'symbol-spacing': 280,
              'text-field': ['to-string', ['get', 'hPa']],
              'text-font': ['Noto Sans Bold'],
              'text-size': 11.5,
              'text-keep-upright': true
            },
            paint: { 'text-color': '#0f1f30', 'text-halo-color': '#ffffff', 'text-halo-width': 2.4 }
          }, 'pressure-centres-label');
          // Intermediate 2-hPa zoom-adaptive isobars — smoothly fade in when zoomed in (z >= 4.5).
          map.addLayer({
            id: 'isobars-minor-casing',
            type: 'line',
            source: 'isobars',
            minzoom: 4.5,
            filter: ['!=', ['%', ['get', 'hPa'], 4], 0],
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': '#0f1f30',
              'line-width': 2.0,
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 4.5, 0, 5.4, 0.4]
            }
          }, 'isobars-casing');
          map.addLayer({
            id: 'isobars-minor-line',
            type: 'line',
            source: 'isobars',
            minzoom: 4.5,
            filter: ['!=', ['%', ['get', 'hPa'], 4], 0],
            layout: { visibility: 'none', 'line-join': 'round', 'line-cap': 'round' },
            paint: {
              'line-color': '#f1f5f9',
              'line-width': 1.05,
              'line-opacity': ['interpolate', ['linear'], ['zoom'], 4.5, 0, 5.4, 0.78]
            }
          }, 'isobars-casing');
          map.addLayer({
            id: 'isobars-minor-label',
            type: 'symbol',
            source: 'isobars',
            minzoom: 5.0,
            filter: ['!=', ['%', ['get', 'hPa'], 4], 0],
            layout: {
              visibility: 'none',
              'symbol-placement': 'line',
              'symbol-spacing': 320,
              'text-field': ['to-string', ['get', 'hPa']],
              'text-font': ['Noto Sans Regular'],
              'text-size': 10,
              'text-keep-upright': true
            },
            paint: {
              'text-color': '#1e293b',
              'text-halo-color': '#ffffff',
              'text-halo-width': 2.0,
              'text-opacity': ['interpolate', ['linear'], ['zoom'], 5.0, 0, 5.8, 0.88]
            }
          }, 'isobars-label');

          map.addSource('pressure-tracks', { type: 'geojson', data: emptyFeatureCollection });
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
            minzoom: 3.5,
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
      windParticlesRef.current?.destroy();
      windParticlesRef.current = null;
      observedFogShaderRef.current = null;
      weatherFieldShaderRef.current = null;
      lightningCapeShaderRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tint base-map water calm muted slate during precipitation so sea never clashes with rain or looks muddy!
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !map.getLayer('water')) return;
    if (field === 'precipitation') {
      map.setPaintProperty('water', 'fill-color', '#b7c8da');
    } else if (origWaterColorRef.current !== undefined) {
      map.setPaintProperty('water', 'fill-color', origWaterColorRef.current as never);
    }
  }, [field, mapReady]);

  // Coastline outline stays visible above weather layers (hidden on plain base map).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const vis = (field !== 'none' || radarEnabled || observedDustEnabled || observedFogEnabled || lightningEnabled || pressureOverlayEnabled) ? 'visible' : 'none';
    ['weather-coastline-halo', 'weather-coastline-outline'].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
    });
  }, [field, lightningEnabled, mapReady, observedDustEnabled, observedFogEnabled, pressureOverlayEnabled, radarEnabled]);

  // Resolve newest complete UTC day for NASA VIIRS NOAA-20 polar-orbiting imagery.
  useEffect(() => {
    if (!polarSatelliteEnabled || polarDate) return;
    let cancelled = false;
    latestPolarDate()
      .then((dateStr) => { if (!cancelled) setPolarDate(dateStr); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [polarDate, polarSatelliteEnabled]);

  // Live observed satellite clouds tile URL (never mixed with stale static sat_world under live tiles).
  const observedCloudsTileUrl = tileRaster?.observedClouds && Object.keys(satTimes).length
    ? satelliteTileUrl(satTimes, 'clouds', 'geocolour')
    : '';

  // Truthful per-source tile loading & failure tracker across ALL active non-satellite tile layers.
  // No premature timeout: loading clears the exact moment real tiles finish, and stays visible while loading;
  // if every tile for a source fails, reports explicit no-data instead of silent blankness.
  const monitoredTileSourceSignature = [
    !useShaderField && field !== 'none' ? `field:${observedCloudsTileUrl || tileRaster?.tileUrl || tileRaster?.imageUrl || (fieldPlan?.type === 'grid' ? fieldPlan.model : '')}` : '',
    observedDustEnabled ? `dust:${currentObservedDustRaster.tileUrl}` : '',
    observedFogEnabled ? `fog:${currentObservedFogRaster.tileUrl}` : '',
    polarSatelliteEnabled ? `polar:${polarDate}` : '',
    radarEnabled ? `radar:${radarFrames[Math.min(radarFrameIndex, Math.max(0, radarFrames.length - 1))]?.path ?? ''}` : '',
    lightningEnabled && forecastHour === 0 ? `lightning:${mtgTimes.lightning ?? ''}` : ''
  ].filter(Boolean).join('|');

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const monitoredIds: string[] = [];
    if (!useShaderField && field !== 'none') {
      monitoredIds.push('weather-field-source', 'weather-grid-source');
    }
    if (observedDustEnabled && currentObservedDustRaster.tileUrl) monitoredIds.push('observed-dust-source');
    if (observedFogEnabled && currentObservedFogRaster.tileUrl) monitoredIds.push('observed-fog-source');
    if (polarSatelliteEnabled && polarDate) monitoredIds.push('polar-satellite-source');
    if (radarEnabled && radarFrames.length > 0) monitoredIds.push('radar-source');
    if (lightningEnabled && forecastHour === 0 && mtgTimes.lightning) monitoredIds.push('lightning-source');

    // Reset per-source tile counters whenever active source set or URLs change.
    tileSourceStatsRef.current = {};
    monitoredIds.forEach((id) => {
      tileSourceStatsRef.current[id] = { loaded: 0, errored: 0 };
    });
    setFailedTileSources([]);

    if (!monitoredIds.length) {
      setLoadingTileSources([]);
      return;
    }

    const syncSources = () => {
      const m = mapRef.current;
      if (!m) return;
      const stillLoading: string[] = [];
      const failed: string[] = [];
      for (const id of monitoredIds) {
        if (!m.getSource(id)) continue;
        if (!m.isSourceLoaded(id)) {
          stillLoading.push(id);
        } else {
          const st = tileSourceStatsRef.current[id];
          if (st && st.errored > 0 && st.loaded === 0) {
            failed.push(id);
          }
        }
      }
      setLoadingTileSources((prev) => (prev.join(',') === stillLoading.join(',') ? prev : stillLoading));
      setFailedTileSources((prev) => (prev.join(',') === failed.join(',') ? prev : failed));
    };

    const onSourceData = (ev: { sourceId?: string; tile?: { state?: string } }) => {
      if (!ev.sourceId || !monitoredIds.includes(ev.sourceId)) return;
      if (ev.tile) {
        const st = (tileSourceStatsRef.current[ev.sourceId] ??= { loaded: 0, errored: 0 });
        if (ev.tile.state === 'loaded' || ev.tile.state === 'reloading') {
          st.loaded += 1;
        }
      }
      syncSources();
    };
    const onErr = (ev: { sourceId?: string; error?: { name?: string; message?: string } }) => {
      if (!ev.sourceId || !monitoredIds.includes(ev.sourceId)) return;
      const aborted = ev.error?.name === 'AbortError' || /abort/i.test(ev.error?.message ?? '');
      if (aborted) return;
      const st = (tileSourceStatsRef.current[ev.sourceId] ??= { loaded: 0, errored: 0 });
      st.errored += 1;
      syncSources();
    };
    const onViewMove = () => {
      syncSources();
    };

    syncSources();
    const raf = window.requestAnimationFrame(syncSources);
    map.on('sourcedata', onSourceData);
    map.on('idle', syncSources);
    map.on('zoomstart', onViewMove);
    map.on('movestart', onViewMove);
    map.on('error', onErr);
    return () => {
      window.cancelAnimationFrame(raf);
      map.off('sourcedata', onSourceData);
      map.off('idle', syncSources);
      map.off('zoomstart', onViewMove);
      map.off('movestart', onViewMove);
      map.off('error', onErr);
    };
  }, [
    currentObservedDustRaster.tileUrl,
    currentObservedFogRaster.tileUrl,
    field,
    fieldPlan,
    forecastHour,
    lightningEnabled,
    mapReady,
    monitoredTileSourceSignature,
    mtgTimes.lightning,
    observedCloudsTileUrl,
    observedDustEnabled,
    observedFogEnabled,
    polarDate,
    polarSatelliteEnabled,
    radarEnabled,
    radarFrameIndex,
    radarFrames,
    tileRaster,
    useShaderField
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'weather-field-source';
    const layerId = 'weather-field-layer';
    const raster = tileRaster;
    if (!raster || useShaderField) {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      return;
    }
    const beforeFieldLayer = map.getLayer('lightning-cape-shader')
      ? 'lightning-cape-shader'
      : firstBaseLabelLayer(map);
    const opacity = satelliteEnabled && field !== 'precipitation'
      ? Math.min(raster.opacity, field === 'clouds' ? 0.52 : 0.74)
      : raster.opacity;

    if (raster.observedClouds) {
      const existing = map.getSource(sourceId) as RasterTileSource | undefined;
      const existingTiles = (existing as unknown as { tiles?: unknown } | undefined)?.tiles;
      const firstTile = Array.isArray(existingTiles) && typeof existingTiles[0] === 'string' ? existingTiles[0] : '';
      if (observedCloudsTileUrl && existing && map.getLayer(layerId)
        && firstTile.startsWith('satmosaic://') && typeof existing.setTiles === 'function') {
        if (firstTile !== observedCloudsTileUrl) existing.setTiles([observedCloudsTileUrl]);
        map.setPaintProperty(layerId, 'raster-opacity', opacity);
        map.setLayerZoomRange(layerId, 0, 24);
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
        minzoom: 0,
        paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
      }, beforeFieldLayer);
      return;
    }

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
      paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
    }, beforeFieldLayer);
  }, [field, tileRaster, mapReady, observedCloudsTileUrl, satelliteEnabled, useShaderField]);

  // Smooth GPU bicubic shader for all global multi-model fields (ECMWF / Blend / GFS / ICON / GEFS).
  useEffect(() => {
    const shader = weatherFieldShaderRef.current;
    if (!mapReady || !shader) return;
    if (!useShaderField || !cloudManifest || !globalGridFile || !shaderMainField || !tileRaster) {
      shader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
      prevShaderFieldRef.current = null;
      setShaderFieldLoading(false);
      setShaderLoadFailed(false);
      return;
    }
    setShaderLoadFailed(false);
    const opacity = satelliteEnabled && field !== 'precipitation' && field !== 'ptype'
      ? Math.min(tileRaster.opacity, field === 'clouds' ? 0.5 : 0.72)
      : tileRaster.opacity;
    const imageKey = `${cloudManifest.run}:${globalGridFile}`;
    const nextImageKey = globalNextGridFile ? `${cloudManifest.run}:${globalNextGridFile}` : '';
    const cached = getCachedGlobalGridImage(cloudManifest, globalGridFile);
    const cachedNext = globalNextGridFile ? getCachedGlobalGridImage(cloudManifest, globalNextGridFile) : undefined;
    let cancelled = false;

    const prefetchAhead = () => {
      [1, 2].forEach((offset) => {
        const nextIdx = (safeHourIndex + offset) % futureHours.length;
        const nextHour = futureHours[nextIdx];
        if (shaderMainField === 'clouds' && nextHour === 0) return;
        prefetchGlobalGridImage(cloudManifest, cloudFrameFor(cloudManifest, nextHour, nowHourMs), shaderMainField, effectiveGlobalModel);
      });
    };

    // Pin "Now" (index 0) grid images in RAM so returning to "Now" after playing forward is 0 ms instant & exact.
    if (safeHourIndex === 0) {
      pinGlobalGridImage(cloudManifest, globalGridFile);
      if (globalNextGridFile) pinGlobalGridImage(cloudManifest, globalNextGridFile);
    }

    if (cached && (!globalNextGridFile || cachedNext)) {
      shader.setState({
        field: shaderMainField,
        image: cached,
        imageKey,
        nextImage: cachedNext ?? null,
        nextImageKey,
        timeMix: globalFieldTimeMix,
        opacity
      });
      prevShaderFieldRef.current = shaderMainField;
      setShaderFieldLoading(false);
      prefetchAhead();
    } else {
      if (cached && !globalNextGridFile) {
        shader.setState({ field: shaderMainField, image: cached, imageKey, nextImage: null, nextImageKey: '', timeMix: 0, opacity });
        prevShaderFieldRef.current = shaderMainField;
      } else if (!playing || prevShaderFieldRef.current !== shaderMainField) {
        // On manual jumps (e.g. returning to "Now"), NEVER keep a stale frame from another hour
        // painted under the new timestamp while the target texture loads.
        shader.setState({ field: null, image: null, imageKey: '', nextImage: null, nextImageKey: '', timeMix: 0, opacity: 0 });
      }
      setShaderFieldLoading(true);
      Promise.all([
        cached ? Promise.resolve(cached) : loadGlobalGridImage(cloudManifest, globalGridFile),
        globalNextGridFile
          ? (cachedNext ? Promise.resolve(cachedNext) : loadGlobalGridImage(cloudManifest, globalNextGridFile).catch(() => null))
          : Promise.resolve(null)
      ])
        .then(([image, nextImg]) => {
          if (cancelled) return;
          shader.setState({
            field: shaderMainField,
            image,
            imageKey,
            nextImage: nextImg,
            nextImageKey,
            timeMix: nextImg ? globalFieldTimeMix : 0,
            opacity
          });
          prevShaderFieldRef.current = shaderMainField;
          setShaderFieldLoading(false);
          setShaderLoadFailed(false);
          prefetchAhead();
        })
        .catch(() => {
          if (cancelled) return;
          shader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
          setShaderFieldLoading(false);
          setShaderLoadFailed(true);
        });
    }

    return () => { cancelled = true; };
  }, [cloudManifest, effectiveGlobalModel, field, futureHours, globalFieldTimeMix, globalGridFile, globalNextGridFile, mapReady, nowHourMs, playing, safeHourIndex, satelliteEnabled, shaderMainField, tileRaster, useShaderField]);

  // Global NOAA GFS Fog/Visibility underlay whenever Observed Fog is enabled so East Asia,
  // Australia, Pacific, Americas & poles seamlessly show global fog outside Meteosat-12/9's disc.
  useEffect(() => {
    const fogShader = observedFogShaderRef.current;
    if (!mapReady || !fogShader) return;
    if (!observedFogEnabled || shaderFailed || !cloudManifest) {
      fogShader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
      return;
    }
    const nowFrame = cloudFrameFor(cloudManifest, 0, nowHourMs);
    const fogGrid = gridFileForField(nowFrame, 'fog', 'ecmwf');
    if (!fogGrid?.file) {
      fogShader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
      return;
    }
    const imageKey = `${cloudManifest.run}:${fogGrid.file}`;
    const opacity = radarEnabled ? 0.45 : 0.78;
    const cached = getCachedGlobalGridImage(cloudManifest, fogGrid.file);
    let cancelled = false;
    if (cached) {
      fogShader.setState({ field: 'fogGlobal', image: cached, imageKey, opacity });
    } else {
      loadGlobalGridImage(cloudManifest, fogGrid.file)
        .then((image) => {
          if (!cancelled) fogShader.setState({ field: 'fogGlobal', image, imageKey, opacity });
        })
        .catch(() => {
          if (!cancelled) fogShader.setState({ field: null, image: null, imageKey: '', opacity: 0 });
        });
    }
    return () => { cancelled = true; };
  }, [cloudManifest, mapReady, nowHourMs, observedFogEnabled, radarEnabled, shaderFailed]);

  // Global forecast manifest (loaded whenever any field, radar, satellite, observed fog, pressure overlay, or lightning is active).
  useEffect(() => {
    if (field === 'none' && !lightningEnabled && !satelliteEnabled && !radarEnabled && !observedFogEnabled && !pressureOverlayEnabled) return;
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
  }, [field, lightningEnabled, observedFogEnabled, pressureOverlayEnabled, radarEnabled, satelliteEnabled]);

  // Fetch static global radar coverage polygons (0 RainViewer requests).
  useEffect(() => {
    if (!radarEnabled || !cloudManifest?.radarCoverage || radarCoverage) return;
    let cancelled = false;
    loadRadarCoverage(cloudManifest)
      .then((geo) => { if (!cancelled && geo) setRadarCoverage(geo); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [cloudManifest, radarCoverage, radarEnabled]);

  // Fetch global pressure / z500 contours + storm tracks for the selected global model (including overlay mode).
  useEffect(() => {
    if ((!showGlobalPressureIsobars && !needsZ500Contours) || !cloudManifest || !globalFieldFrame || !resolvedPressureFile) return;
    let cancelled = false;
    const key = `${cloudManifest.run}:${resolvedPressureFile}`;
    setPressureLoadFailedKey('');
    loadGlobalPressureFrame(cloudManifest, globalFieldFrame, effectiveGlobalModel)
      .then((frame) => {
        if (cancelled) return;
        if (frame) {
          setGlobalPressureData({ run: cloudManifest.run, key, frame });
        } else {
          setPressureLoadFailedKey(key);
        }
      })
      .catch(() => {
        if (!cancelled) setPressureLoadFailedKey(key);
      });

    if (useGlobalPressure) {
      loadGlobalPressureTracks(cloudManifest, effectiveGlobalModel)
        .then((tracks) => {
          if (!cancelled) setGlobalPressureTracks(tracks);
        })
        .catch(() => undefined);
    }

    // Prefetch next 2 forecast steps for instant playback.
    [1, 2].forEach((offset) => {
      const nextHour = futureHours[(safeHourIndex + offset) % futureHours.length];
      const nextFrame = cloudFrameFor(cloudManifest, nextHour, nowHourMs);
      const nextFile = resolvePressureFile(nextFrame, effectiveGlobalModel);
      if (nextFrame && nextFile && nextFile !== resolvedPressureFile) {
        loadGlobalPressureFrame(cloudManifest, nextFrame, effectiveGlobalModel).catch(() => undefined);
      }
    });
    return () => { cancelled = true; };
  }, [cloudManifest, effectiveGlobalModel, futureHours, globalFieldFrame, needsZ500Contours, nowHourMs, resolvedPressureFile, safeHourIndex, showGlobalPressureIsobars, useGlobalPressure]);

  // Fetch global wind UV texture (for animated streamline particles + zoom-adaptive arrows).
  const activeWindUvFile = useGlobalWind && globalFieldFrame
    ? (field === 'jet250' ? globalFieldFrame.jetUv : globalFieldFrame.windUv)
    : undefined;

  useEffect(() => {
    if (!useGlobalWind || !cloudManifest || !globalFieldFrame) {
      setDecodedWindGrid(null);
      return;
    }
    let cancelled = false;
    const isJet = field === 'jet250';
    if (activeWindUvFile) {
      const key = `${cloudManifest.run}:${activeWindUvFile}`;
      loadGlobalGridImage(cloudManifest, activeWindUvFile)
        .then((img) => {
          if (cancelled) return;
          const decoded = decodeWindUvImage(img, isJet ? 120 : 60);
          if (decoded) setDecodedWindGrid({ key, grid: decoded, isJet });
        })
        .catch(() => undefined);
      // Prefetch next step wind UV.
      const nextHour = futureHours[(safeHourIndex + 1) % futureHours.length];
      const nextFrame = cloudFrameFor(cloudManifest, nextHour, nowHourMs);
      const nextUv = isJet ? nextFrame?.jetUv : nextFrame?.windUv;
      if (nextUv) loadGlobalGridImage(cloudManifest, nextUv).catch(() => undefined);
    } else if (!isJet && globalFieldFrame.windVec) {
      // Fallback to legacy sparse vector JSON when pointing at old cloud-data.
      const key = `${cloudManifest.run}:${globalFieldFrame.windVec}`;
      loadGlobalWindVectors(cloudManifest, globalFieldFrame)
        .then((vectors) => {
          if (!cancelled) setGlobalWindVectors({ run: cloudManifest.run, key, vectors });
        })
        .catch(() => undefined);
    }
    return () => { cancelled = true; };
  }, [activeWindUvFile, cloudManifest, field, futureHours, globalFieldFrame, nowHourMs, safeHourIndex, useGlobalWind]);

  const expectedWindUvKey = useGlobalWind && cloudManifest && activeWindUvFile
    ? `${cloudManifest.run}:${activeWindUvFile}`
    : '';
  const activeDecodedWindGrid = decodedWindGrid && expectedWindUvKey && decodedWindGrid.key === expectedWindUvKey
    ? decodedWindGrid
    : null;

  // Drive animated WindParticlesOverlay (Flat + 3D Globe).
  useEffect(() => {
    const overlay = windParticlesRef.current;
    if (!overlay || !mapReady) return;
    const showParticles =
      useGlobalWind
      && windParticlesEnabled
      && !reducedMotion
      && !!activeDecodedWindGrid
      && (field === 'wind' || field === 'gusts' || field === 'jet250' || field === 'pressure');
    overlay.setState({
      enabled: showParticles,
      grid: showParticles ? activeDecodedWindGrid.grid : null,
      isJet: field === 'jet250',
      compact: isCompactMapViewport()
    });
  }, [activeDecodedWindGrid, field, mapReady, reducedMotion, useGlobalWind, windParticlesEnabled]);

  // Rest of the world outside regional GEM/JMA grid box.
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
    ['polar-satellite-layer', ...SAT_SLOT_LAYERS].forEach((id) => {
      if (map.getLayer(id)) map.moveLayer(id, layerId);
    });
  }, [gridField, mapReady, outsideRaster, satelliteEnabled]);

  // Regional GEM/JMA model grid + zoom-adaptive wind/jet arrows.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'weather-grid-source';
    const layerId = 'weather-grid-layer';
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);

    const windSource = map.getSource('grid-wind') as GeoJSONSource | undefined;
    const plan = fieldPlan;
    const showAdaptiveGlobalWind = useGlobalWind && (field === 'wind' || field === 'jet250' || (field === 'pressure' && reducedMotion)) && !!activeDecodedWindGrid;
    const expectedWindKey = useGlobalWind && field === 'wind' && !activeDecodedWindGrid && cloudManifest && globalFieldFrame?.windVec
      ? `${cloudManifest.run}:${globalFieldFrame.windVec}`
      : '';
    const activeLegacyWind = expectedWindKey && globalWindVectors && globalWindVectors.key === expectedWindKey
      ? globalWindVectors.vectors
      : null;
    const showGridWind = !useGlobalWind && plan?.type === 'grid' && gridField === 'wind';
    const showWind = showAdaptiveGlobalWind || !!activeLegacyWind || showGridWind;

    if (map.getLayer('grid-wind-arrows')) {
      map.setLayoutProperty('grid-wind-arrows', 'visibility', showWind ? 'visible' : 'none');
      map.setPaintProperty(
        'grid-wind-arrows',
        'icon-color',
        (field === 'jet250' ? jetArrowColourExpression : windColourExpression) as never
      );
    }

    if (showAdaptiveGlobalWind && activeDecodedWindGrid) {
      const b = map.getBounds();
      const z = map.getZoom();
      const bounds = projection === 'globe' && z < 2.6
        ? { west: -180, east: 180, south: -83, north: 83 }
        : { west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth() };
      windSource?.setData(
        buildAdaptiveWindArrows(activeDecodedWindGrid.grid, bounds, z, field === 'jet250' ? 35 : 0)
      );
    } else if (activeLegacyWind) {
      windSource?.setData({
        type: 'FeatureCollection',
        features: activeLegacyWind.map(([lon, lat, kn, to]) => ({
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
          properties: { kn: Math.round(speed[i][j]), to: (direction[i][j] + 180) % 360 }
        }))).filter((feature) => Number.isFinite(feature.properties.kn) && Number.isFinite(feature.properties.to))
      });
    } else {
      windSource?.setData(emptyFeatureCollection);
    }

    if (useGlobalField || !plan || plan.type !== 'grid' || !gridField || !gridLayer) return;
    const { grid, t: gridT } = plan;
    const drawn = gridField === 'temperature'
      ? { field: grid.values.temperature_2m[gridT], stops: temperatureStops, smoothPx: 3 }
      : gridField === 'precipitation'
        ? { field: rainWindow(grid, forecastHour)?.field, stops: precipitationStops, smoothPx: 3 }
        : gridField === 'humidity'
          ? { field: grid.values.relative_humidity_2m[gridT], stops: humidityStops, smoothPx: 4 }
          : gridField === 'wind'
            ? { field: grid.values.wind_speed_10m[gridT], stops: windStops, smoothPx: 3 }
            : gridField === 'pressure'
              ? { field: grid.values.pressure_msl[gridT], stops: pressureStops, smoothPx: 4 }
              : { field: grid.values.cloud_cover[gridT], stops: cloudStops, smoothPx: 7 };
    if (!drawn.field) return;
    const image = renderFieldImage(grid, drawn.field, drawn.stops, false, drawn.smoothPx);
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
          'raster-fade-duration': 0,
          'raster-resampling': 'linear'
        }
      }, m.getLayer('lightning-cape-shader') ? 'lightning-cape-shader' : firstBaseLabelLayer(m));
    };
    if (gridField === 'clouds' && globalCloudBase && cloudManifest && plan.model !== 'ecmwf') {
      let cancelled = false;
      cloudsWithModelInset(cloudManifest, globalCloudBase, image, GRID_DOMAIN, EDGE_FADE)
        .then((composite) => { if (!cancelled) add(composite); })
        .catch(() => { if (!cancelled) add(image); });
      return () => { cancelled = true; };
    }
    add(image);
  }, [
    cloudManifest,
    activeDecodedWindGrid,
    field,
    fieldPlan,
    forecastHour,
    globalCloudBase,
    globalFieldFrame,
    globalWindVectors,
    gridField,
    gridLayer,
    mapReady,
    projection,
    satelliteEnabled,
    useGlobalField,
    useGlobalWind,
    viewportNonce
  ]);

  // Lazy-load regional Open-Meteo model grids (for GEM / JMA).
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

  // Meteosat-12 live observation timestamps (GeoColour, Dust RGB, Fog RGB, Lightning).
  useEffect(() => {
    if (!needsGeo && !needsDustMtg && !needsFogMtg && !needsLightning) return;
    let cancelled = false;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      Promise.all([
        needsGeo ? latestMtgTime('mtg_fd:rgb_geocolour').catch(() => undefined) : Promise.resolve(undefined),
        needsDustMtg ? latestMtgTime('mtg_fd:rgb_dust').catch(() => undefined) : Promise.resolve(undefined),
        needsFogMtg ? latestMtgTime('mtg_fd:rgb_fog').catch(() => undefined) : Promise.resolve(undefined),
        needsLightning ? latestMtgTime('mtg_fd:li_afa').catch(() => undefined) : Promise.resolve(undefined)
      ]).then(([geo, dust, fog, lightning]) => {
        if (cancelled) return;
        setMtgTimes((previous) => {
          const next = {
            geo: geo ?? previous.geo,
            dust: dust ?? previous.dust,
            fog: fog ?? previous.fog,
            lightning: lightning ?? previous.lightning
          };
          return next.geo === previous.geo
            && next.dust === previous.dust
            && next.fog === previous.fog
            && next.lightning === previous.lightning
            ? previous
            : next;
        });
      });
    };
    check();
    const timer = window.setInterval(check, 120000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [needsDustMtg, needsFogMtg, needsGeo, needsLightning]);

  // Background refresh for cached Open-Meteo regional grids.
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

  // Point reading on map click (matches selected model, 10-day horizon, hourly UV, and exact AOD from grid!).
  const readingModel = useGlobalField
    ? actualGlobalModel
    : fieldPlan?.type === 'grid' || fieldPlan?.type === 'loading'
      ? GRID_MODELS[fieldPlan.model].api
      : field === 'clouds'
        ? GRID_MODELS[forecastSource in GRID_MODELS ? forecastSource as GridModelKey : 'ecmwf'].api
        : 'dwd';

  useEffect(() => {
    readingAbortRef.current?.abort();
    if (!pendingLocation) {
      setSelectedFieldReading(null);
      return;
    }
    if (field === 'none') {
      // When no numeric forecast field is active, still display a clear reading for active pressure overlay or CAPE layers.
      if (pressureOverlayEnabled) {
        const controller = new AbortController();
        readingAbortRef.current = controller;
        const pGridSpec = cloudManifest && globalFieldFrame
          ? gridFileForField(globalFieldFrame, 'pressure', effectiveGlobalModel)
          : undefined;
        const pImg = cloudManifest && pGridSpec?.file ? getCachedGlobalGridImage(cloudManifest, pGridSpec.file) : undefined;
        const sampledP = pImg ? sampleGridScalar(pImg, 'pressure', pendingLocation.lon, pendingLocation.lat) : null;
        const sampledT3 = pImg ? samplePressureTendency3h(pImg, pendingLocation.lon, pendingLocation.lat) : null;
        const instantP = sampledP !== null && Number.isFinite(sampledP)
          ? formatFieldReading('pressure', sampledP, language, undefined, undefined, sampledT3)
          : null;
        setSelectedFieldReading({
          text: instantP ?? (language === 'ar' ? 'جاري قراءة الضغط…' : 'Reading pressure…')
        });
        const timer = window.setTimeout(() => {
          fetchWeatherMapReading(
            pendingLocation,
            'pressure',
            language,
            forecastHour,
            controller.signal,
            globalFieldFrame?.valid,
            readingModel,
            sampledP,
            sampledT3
          )
            .then((point) => {
              if (!controller.signal.aborted && point) setSelectedFieldReading({ text: point.label });
            })
            .catch(() => {
              if (!controller.signal.aborted && !instantP) {
                setSelectedFieldReading({ text: language === 'ar' ? 'تعذّرت القراءة الآن' : 'Reading unavailable' });
              }
            });
        }, 80);
        return () => { window.clearTimeout(timer); controller.abort(); };
      }
      if (lightningEnabled && forecastHour > 0 && cloudManifest && resolvedCapeGrid) {
        const capeImg = getCachedGlobalGridImage(cloudManifest, resolvedCapeGrid.file);
        const capeVal = capeImg ? sampleGridScalar(capeImg, 'cape', pendingLocation.lon, pendingLocation.lat) : null;
        if (capeVal !== null && Number.isFinite(capeVal)) {
          setSelectedFieldReading({
            text: `${Math.round(capeVal)} ${language === 'ar' ? 'جول/كغ (CAPE)' : 'J/kg (CAPE)'}`
          });
          return;
        }
      }
      setSelectedFieldReading(null);
      return;
    }
    const isUnavailableStep =
      (field === 'dust' && !hasGlobalDust && !!cloudManifest)
      || (field === 'aerosol' && !hasGlobalAerosol && !!cloudManifest)
      || (field === 'uv' && !hasGlobalUv && !!cloudManifest)
      || (useGlobalField && shaderLoadFailed);
    if (isUnavailableStep) {
      setSelectedFieldReading({
        text: language === 'ar' ? 'لا توجد بيانات لهذا الوقت' : 'No data for this time'
      });
      return;
    }

    const controller = new AbortController();
    readingAbortRef.current = controller;

    // 1) Instant (0 ms) reading directly from the already-loaded map shader or regional model grid!
    let sampled: number | null = null;
    let sampledDirection: number | undefined;
    let sampledTendency3h: number | null = null;

    if (cloudManifest && globalFieldFrame) {
      const sampleTargetField: ShaderField | null =
        shaderMainField ?? (field === 'clouds' ? 'clouds' : null);
      const gridSpec = sampleTargetField
        ? (globalGridFile ? { file: globalGridFile } : gridFileForField(globalFieldFrame, sampleTargetField, effectiveGlobalModel))
        : undefined;
      if (sampleTargetField && gridSpec?.file) {
        const cachedImg = getCachedGlobalGridImage(cloudManifest, gridSpec.file);
        const nextCachedImg = globalNextGridFile ? getCachedGlobalGridImage(cloudManifest, globalNextGridFile) : undefined;
        if (cachedImg) {
          sampled = sampleGridScalar(
            cachedImg,
            sampleTargetField,
            pendingLocation.lon,
            pendingLocation.lat,
            nextCachedImg,
            globalFieldTimeMix
          );
          if (field === 'pressure') {
            sampledTendency3h = samplePressureTendency3h(cachedImg, pendingLocation.lon, pendingLocation.lat);
          }
        }
      }
      if ((field === 'wind' || field === 'jet250') && activeDecodedWindGrid) {
        const [u, v] = sampleWindUv(activeDecodedWindGrid.grid, pendingLocation.lon, pendingLocation.lat);
        if (Math.hypot(u, v) > 0.05) {
          sampledDirection = ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
        }
      }
    }

    if (sampled === null && fieldPlan?.type === 'grid') {
      const g = fieldPlan.grid;
      if (field === 'precipitation') {
        const win = rainWindow(g, forecastHour, nowHourMs);
        if (win) sampled = sampleRegionalFieldPoint(g, win.field, pendingLocation.lon, pendingLocation.lat);
      } else {
        const varMap: Partial<Record<WeatherMapField, keyof typeof g.values>> = {
          temperature: 'temperature_2m',
          clouds: 'cloud_cover',
          wind: 'wind_speed_10m',
          humidity: 'relative_humidity_2m',
          pressure: 'pressure_msl'
        };
        const gv = varMap[field];
        if (gv) {
          sampled = sampleRegionalGridPoint(g, gv, fieldPlan.t, pendingLocation.lon, pendingLocation.lat);
          if (field === 'wind') {
            const dir = sampleRegionalGridPoint(g, 'wind_direction_10m', fieldPlan.t, pendingLocation.lon, pendingLocation.lat);
            if (dir !== null) sampledDirection = dir;
          }
          if (field === 'pressure' && sampled !== null && fieldPlan.t >= 3) {
            const prev3 = sampleRegionalGridPoint(g, 'pressure_msl', fieldPlan.t - 3, pendingLocation.lon, pendingLocation.lat);
            if (prev3 !== null && Number.isFinite(prev3)) {
              sampledTendency3h = sampled - prev3;
            }
          }
        }
      }
    }

    let instantLabel: string | null = null;
    if (sampled !== null && Number.isFinite(sampled)) {
      instantLabel = (field === 'dust' || field === 'aerosol')
        ? formatFieldReading(field, Number.NaN, language, undefined, sampled)
        : formatFieldReading(field, sampled, language, sampledDirection, undefined, sampledTendency3h);
      setSelectedFieldReading({ text: instantLabel });
    } else {
      setSelectedFieldReading({
        text: language === 'ar' ? 'جاري قراءة قيمة الطبقة…' : 'Reading layer value…'
      });
    }

    // 2) Refine asynchronously with Open-Meteo point API (adds µg/m³ for dust/aerosol, exact MSLP + 3h tendency, etc.)
    //    WITHOUT ever wiping an already-available instant grid reading on failure!
    const timer = window.setTimeout(() => {
      fetchWeatherMapReading(
        pendingLocation,
        field,
        language,
        field === 'dust' && !hasGlobalDust ? 0 : forecastHour,
        controller.signal,
        fieldRaster?.validTime,
        readingModel,
        sampled,
        sampledTendency3h
      )
        .then((point) => {
          if (!controller.signal.aborted && point) {
            setSelectedFieldReading({ text: point.label });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && !instantLabel) {
            setSelectedFieldReading({
              text: language === 'ar' ? 'تعذّرت القراءة الآن' : 'Reading unavailable'
            });
          }
        });
    }, 80);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    cloudManifest,
    activeDecodedWindGrid,
    effectiveGlobalModel,
    field,
    fieldPlan,
    fieldRaster?.validTime,
    forecastHour,
    globalFieldFrame,
    globalFieldTimeMix,
    globalGridFile,
    globalNextGridFile,
    hasGlobalAerosol,
    hasGlobalDust,
    hasGlobalUv,
    language,
    lightningEnabled,
    pendingLocation,
    pressureOverlayEnabled,
    readingModel,
    resolvedCapeGrid,
    shaderLoadFailed,
    shaderMainField,
    useGlobalField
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
  }, [mapReady, selectedCoordinates.lat, selectedCoordinates.lon, selectedFieldReading?.text]);

  // Base-map labels in the selected language.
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

  // Desktop: pad map cleanly when layers drawer is open.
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
    const shouldFly = projectionFlyPendingRef.current;
    projectionFlyPendingRef.current = false;
    map.stop();
    map.setProjection({ type: projection === 'globe' ? 'globe' : 'mercator' });
    globeActive = projection === 'globe';
    if (projection === 'globe') {
      map.setMaxBounds(null);
      const targetLat = shouldFly ? location.lat : map.getCenter().lat;
      const fit = globeFitZoom(map, targetLat);
      applyGlobeZoomConstraint(map);
      if (shouldFly) {
        map.flyTo({
          center: [location.lon, location.lat],
          zoom: fit,
          pitch: 0,
          bearing: 0,
          duration: 750
        });
      } else if (map.getZoom() < fit - 0.05) {
        map.easeTo({ zoom: fit, duration: 400 });
      }
    } else {
      map.setTransformConstrain(undefined);
      map.setMaxBounds(WORLD_BOUNDS);
      fitWorldZoom(map);
      if (shouldFly) {
        map.flyTo({
          center: [location.lon, location.lat],
          zoom: 5,
          pitch: 0,
          bearing: 0,
          duration: 750
        });
      }
    }
  }, [mapReady, projection]);

  // Satellites inside the current viewport.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !needsSatTimes) return;
    const update = () => {
      const bounds = map.getBounds();
      const globe = projection === 'globe' && map.getZoom() < 2.5;
      const centre = map.getCenter();
      const west = globe ? centre.lng - 90 : Math.max(-180, bounds.getWest());
      const east = globe ? centre.lng + 90 : Math.min(180, bounds.getEast());
      const south = globe ? -80 : Math.max(-85, bounds.getSouth());
      const north = globe ? 80 : Math.min(85, bounds.getNorth());
      const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;
      const keys = east - west >= 359 ? satellitesInBox(-180, south, 180, north) : satellitesInBox(wrapLon(west), south, wrapLon(east), north);
      setViewSats((previous) => (previous.join() === keys.join() ? previous : keys));
      const domSat = dominantSatelliteAt(wrapLon(centre.lng), centre.lat);
      setCenterSatKey((previous) => (previous === domSat ? previous : domSat));
    };
    update();
    map.on('moveend', update);
    return () => { map.off('moveend', update); };
  }, [mapReady, needsSatTimes, projection]);

  // Fetch latest 5-satellite times + 7-frame 2-hour animation history once cleanly (no churn on mtgTimes).
  useEffect(() => {
    if (!needsSatTimes) return;
    let cancelled = false;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      latestSatelliteTimes()
        .then((times) => {
          if (cancelled) return;
          setSatTimes((previous) => (JSON.stringify(previous) === JSON.stringify(times) ? previous : times));
          if (satelliteEnabled) {
            return latestSatelliteHistory(times.mtg, 7, 20).then((frames) => {
              if (cancelled || !frames.length) return;
              setSatHistory((prev) => (JSON.stringify(prev) === JSON.stringify(frames) ? prev : frames));
            });
          }
        })
        .catch(() => undefined);
    };
    check();
    const timer = window.setInterval(check, 120000);
    const stopListening = onSatelliteFrameIncomplete(check);
    return () => { cancelled = true; window.clearInterval(timer); stopListening(); };
  }, [needsSatTimes, satelliteEnabled]);

  // Fetch RainViewer past frames (last 8) + 6 client-side optical-flow advection nowcast frames (+10..+60 min).
  useEffect(() => {
    if (!mapReady || !radarEnabled || radarFrames.length) return;
    const controller = new AbortController();
    fetchRadarFrames(controller.signal)
      .then((frames) => {
        setRadarFrames(frames);
        // Start on the newest REAL observed past frame (right before the +10m nowcast frames).
        const lastPastIdx = frames.reduce((acc, f, idx) => (f.kind === 'past' ? idx : acc), 0);
        setRadarFrameIndex(lastPastIdx);
        setError('');
      })
      .catch(() => setError(language === 'ar' ? 'تعذر تحميل الرادار الآن' : 'Radar is unavailable'));
    return () => controller.abort();
  }, [language, mapReady, radarEnabled, radarFrames.length]);

  // Render Radar echoes (`rvpast://` LRU-cached + `rvnowcast://` optical-flow) + Pixel-Exact RainViewer Coverage Mask.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'radar-source';
    const layerId = 'radar-layer';
    const baseMaskSourceId = 'radar-coverage-base-source';
    const baseMaskLayerId = 'radar-coverage-base-layer';
    const maskSourceId = 'radar-coverage-mask-source';
    const maskLayerId = 'radar-coverage-mask-layer';

    if (!radarEnabled) {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      if (map.getLayer(maskLayerId)) map.removeLayer(maskLayerId);
      if (map.getSource(maskSourceId)) map.removeSource(maskSourceId);
      if (map.getLayer(baseMaskLayerId)) map.removeLayer(baseMaskLayerId);
      if (map.getSource(baseMaskSourceId)) map.removeSource(baseMaskSourceId);
      if (map.getLayer('radar-coverage-outline')) map.setLayoutProperty('radar-coverage-outline', 'visibility', 'none');
      return;
    }

    const labelAnchor = firstBaseLabelLayer(map);
    if (map.getLayer('radar-coverage-outline')) {
      map.setLayoutProperty('radar-coverage-outline', 'visibility', 'none');
    }

    // 1. Pixel-exact zoom-invariant RainViewer coverage mask across ALL zoom levels (z=0..6, overzoomed beyond).
    //    Rendering per-zoom 256px `rvcov://` tiles (cached 48h by CDN + LRU in memory) keeps the 45° diagonal hatch
    //    and cyan coverage boundary razor-sharp at regional zoom (z=2..4) AND Jordan zoom (z=5..10) with zero black wash!
    if (map.getLayer(baseMaskLayerId)) map.removeLayer(baseMaskLayerId);
    if (map.getSource(baseMaskSourceId)) map.removeSource(baseMaskSourceId);

    if (!map.getSource(maskSourceId)) {
      map.addSource(maskSourceId, {
        type: 'raster',
        tiles: [radarCoverageTileUrl()],
        tileSize: 256,
        minzoom: 0,
        maxzoom: 6,
        bounds: webMercatorBounds
      });
      map.addLayer({
        id: maskLayerId,
        type: 'raster',
        source: maskSourceId,
        paint: { 'raster-opacity': 1, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
      }, labelAnchor);
    }

    // 2. Radar echo tiles (past via LRU-cached `rvpast://`, nowcast via optical-flow `rvnowcast://`).
    if (!radarFrames.length) return;
    const frame = radarFrames[Math.min(radarFrameIndex, radarFrames.length - 1)];
    const tileUrl = frame.kind === 'nowcast'
      ? radarNowcastTileUrl(frame.host, frame.path, frame.prevPath ?? frame.path, frame.step ?? 1)
      : radarPastTileUrl(frame.host, frame.path);

    const existing = map.getSource(sourceId) as RasterTileSource | undefined;
    if (existing && map.getLayer(layerId) && typeof existing.setTiles === 'function') {
      const current = (existing as unknown as { tiles?: string[] }).tiles?.[0];
      if (current !== tileUrl) existing.setTiles([tileUrl]);
      return;
    }
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
    map.addSource(sourceId, {
      type: 'raster',
      tiles: [tileUrl],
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
        'raster-opacity': 0.78,
        'raster-fade-duration': 0,
        'raster-resampling': 'linear'
      }
    }, labelAnchor);
  }, [cloudManifest, mapReady, radarEnabled, radarFrameIndex, radarFrames]);

  // Satellite (GeoColour / Enhanced IR / Water Vapor + 2h loop), Polar Satellite, Observed Dust RGB & Observed Fog RGB.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const beforeFieldAnchor = () => (
      map.getLayer('weather-field-layer') ? 'weather-field-layer'
      : map.getLayer('weather-outside-layer') ? 'weather-outside-layer'
      : map.getLayer('weather-grid-layer') ? 'weather-grid-layer'
      : map.getLayer('weather-field-shader') ? 'weather-field-shader'
      : firstBaseLabelLayer(map)
    );
    const fullCover = !!fieldRaster && field !== 'precipitation' && field !== 'clouds' && field !== 'ptype' && field !== 'fog';
    const configureRaster = (
      enabled: boolean,
      sourceId: string,
      layerId: string,
      raster: WeatherRasterLayer,
      belowField = false,
      minzoom = 0,
      opacityOverride?: number,
      forceRecreate = false
    ) => {
      const opacity = opacityOverride ?? (belowField && fieldRaster ? Math.min(raster.opacity, fullCover ? 0.42 : 0.62) : raster.opacity);
      const existing = map.getSource(sourceId) as RasterTileSource | undefined;
      const beforeId = belowField ? beforeFieldAnchor() : firstBaseLabelLayer(map);
      if (!forceRecreate && enabled && raster.tileUrl && existing && map.getLayer(layerId) && typeof existing.setTiles === 'function') {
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
          'raster-opacity': opacity,
          'raster-fade-duration': 0,
          'raster-resampling': 'linear'
        }
      }, beforeId);
    };

    // 1. Optional NASA VIIRS NOAA-20 daily polar satellite.
    configureRaster(
      polarSatelliteEnabled,
      'polar-satellite-source',
      'polar-satellite-layer',
      polarSatelliteRaster(polarDate),
      true
    );

    // 2. Geostationary 5-satellite picture (GeoColour / Enhanced IR / Water Vapor + 2-hour loop).
    // True 2-slot GPU ping-pong double-buffering: the last completed frame stays 100% untouched on
    // `frontSlot` at full target opacity (never cleared or re-decoded) while the next frame loads
    // invisibly on `pendingSlot` (`raster-opacity: 0.001`), then swaps atomically once 100% loaded.
    const sat = satelliteRaster(activeLoopSatTimes, satChannel);
    const satTargetOpacity = fieldRaster ? Math.min(sat.opacity, fullCover ? 0.42 : 0.62) : sat.opacity;
    const clearSatSlot = (slot: 0 | 1) => {
      const lId = SAT_SLOT_LAYERS[slot];
      const sId = SAT_SLOT_SOURCES[slot];
      if (map.getLayer(lId)) map.removeLayer(lId);
      if (map.getSource(sId)) map.removeSource(sId);
    };
    const clearAllSatSlots = () => {
      clearSatSlot(0);
      clearSatSlot(1);
    };

    if (!satelliteEnabled) {
      if (satRetryTimerRef.current) {
        window.clearTimeout(satRetryTimerRef.current);
        satRetryTimerRef.current = null;
      }
      satPrefetchAbortRef.current?.abort();
      satPrefetchAbortRef.current = null;
      clearAllSatSlots();
      satActiveInfoRef.current = {
        frontSlot: null,
        frontUrl: '',
        frontChannel: satChannel,
        pendingSlot: null,
        pendingUrl: '',
        pendingChannel: satChannel,
        pendingSawTile: false,
        pendingErrorCount: 0,
        pendingRetryCount: 0,
        targetOpacity: satTargetOpacity
      };
      setSatTilesLoading(false);
      setSatTileFailed(false);
    } else if (!sat.tileUrl) {
      if (satRetryTimerRef.current) {
        window.clearTimeout(satRetryTimerRef.current);
        satRetryTimerRef.current = null;
      }
      clearAllSatSlots();
      satActiveInfoRef.current = {
        frontSlot: null,
        frontUrl: '',
        frontChannel: satChannel,
        pendingSlot: null,
        pendingUrl: '',
        pendingChannel: satChannel,
        pendingSawTile: false,
        pendingErrorCount: 0,
        pendingRetryCount: 0,
        targetOpacity: satTargetOpacity
      };
      setSatTilesLoading(true);
      setSatTileFailed(false);
    } else {
      const info = satActiveInfoRef.current;
      const beforeSat = beforeFieldAnchor();
      info.targetOpacity = satTargetOpacity;

      const frontExists = info.frontSlot !== null
        && !!map.getSource(SAT_SLOT_SOURCES[info.frontSlot])
        && !!map.getLayer(SAT_SLOT_LAYERS[info.frontSlot]);
      const pendingExists = info.pendingSlot !== null
        && !!map.getSource(SAT_SLOT_SOURCES[info.pendingSlot])
        && !!map.getLayer(SAT_SLOT_LAYERS[info.pendingSlot]);

      if (frontExists && info.frontSlot !== null && info.frontUrl === sat.tileUrl && info.frontChannel === satChannel) {
        // Requested frame is already the active completed front slot — cancel any obsolete pending load.
        if (satRetryTimerRef.current) {
          window.clearTimeout(satRetryTimerRef.current);
          satRetryTimerRef.current = null;
        }
        if (info.pendingSlot !== null && info.pendingSlot !== info.frontSlot) {
          clearSatSlot(info.pendingSlot);
        }
        info.pendingSlot = null;
        info.pendingUrl = '';
        info.pendingSawTile = false;
        info.pendingErrorCount = 0;
        info.pendingRetryCount = 0;
        map.setPaintProperty(SAT_SLOT_LAYERS[info.frontSlot], 'raster-opacity', satTargetOpacity);
        setSatTilesLoading(!map.isSourceLoaded(SAT_SLOT_SOURCES[info.frontSlot]));
        setSatTileFailed(false);
      } else if (pendingExists && info.pendingSlot !== null && info.pendingUrl === sat.tileUrl && info.pendingChannel === satChannel) {
        // Requested frame is already loading in pendingSlot — keep frontSlot visible at updated opacity.
        if (frontExists && info.frontSlot !== null) {
          map.setPaintProperty(SAT_SLOT_LAYERS[info.frontSlot], 'raster-opacity', satTargetOpacity);
        }
      } else {
        if (satRetryTimerRef.current) {
          window.clearTimeout(satRetryTimerRef.current);
          satRetryTimerRef.current = null;
        }
        // Only clear frontSlot when switching to a DIFFERENT spectral channel (never mix channels!).
        // Within the SAME channel, frontSlot stays 100% untouched & visible until pendingSlot finishes!
        if (!frontExists || info.frontSlot === null || info.frontChannel !== satChannel) {
          if (info.frontSlot !== null) clearSatSlot(info.frontSlot);
          info.frontSlot = null;
          info.frontUrl = '';
          info.frontChannel = satChannel;
        } else {
          map.setPaintProperty(SAT_SLOT_LAYERS[info.frontSlot], 'raster-opacity', satTargetOpacity);
        }

        const nextSlot: 0 | 1 = info.frontSlot === 0 ? 1 : 0;
        clearSatSlot(nextSlot);
        map.addSource(SAT_SLOT_SOURCES[nextSlot], {
          type: 'raster',
          tiles: [sat.tileUrl],
          tileSize: sat.tileSize,
          maxzoom: sat.maxZoom,
          bounds: webMercatorBounds,
          attribution: sat.attribution
        });
        map.addLayer({
          id: SAT_SLOT_LAYERS[nextSlot],
          type: 'raster',
          source: SAT_SLOT_SOURCES[nextSlot],
          paint: {
            // Invisible (0.001) until ALL viewport tiles finish, with 0ms opacity transition
            // so promoting pendingSlot -> frontSlot swaps atomically in 1 GPU frame with ZERO fade dip!
            'raster-opacity': 0.001,
            'raster-opacity-transition': { duration: 0, delay: 0 },
            'raster-fade-duration': 0,
            'raster-resampling': 'linear'
          }
        }, beforeSat);

        info.pendingSlot = nextSlot;
        info.pendingUrl = sat.tileUrl;
        info.pendingChannel = satChannel;
        info.pendingSawTile = false;
        info.pendingErrorCount = 0;
        info.pendingRetryCount = 0;
        setSatTilesLoading(true);
        setSatTileFailed(false);
      }
    }

    // 3. Observed Meteosat-12 Dust RGB (renders ABOVE weather fields so Dust RGB colors stay vivid
    //    even when a surface field like Temperature is active; steps back cleanly when radar is on).
    configureRaster(
      observedDustEnabled,
      'observed-dust-source',
      'observed-dust-layer',
      currentObservedDustRaster,
      false,
      0,
      radarEnabled ? 0.5 : (field !== 'none' ? 0.72 : 0.82)
    );

    // 4. Observed Meteosat-12 Fog / Low Cloud RGB (renders ABOVE weather fields so Fog RGB stays vivid).
    configureRaster(
      observedFogEnabled,
      'observed-fog-source',
      'observed-fog-layer',
      currentObservedFogRaster,
      false,
      0,
      radarEnabled ? 0.5 : (field !== 'none' ? 0.72 : 0.82)
    );

    const orderedUnder: string[] = ['polar-satellite-layer'];
    const satSlots = satActiveInfoRef.current;
    if (satSlots.frontSlot !== null) orderedUnder.push(SAT_SLOT_LAYERS[satSlots.frontSlot]);
    if (satSlots.pendingSlot !== null && satSlots.pendingSlot !== satSlots.frontSlot) {
      orderedUnder.push(SAT_SLOT_LAYERS[satSlots.pendingSlot]);
    }
    const fieldTop = beforeFieldAnchor();
    orderedUnder.forEach((id) => {
      if (map.getLayer(id) && fieldTop && id !== fieldTop) {
        map.moveLayer(id, fieldTop);
      }
    });
    const overlayAnchor = map.getLayer('weather-coastline-halo')
      ? 'weather-coastline-halo'
      : firstBaseLabelLayer(map);
    ['observed-fog-global-shader', 'observed-fog-layer', 'observed-dust-layer'].forEach((id) => {
      if (map.getLayer(id) && overlayAnchor && id !== overlayAnchor) {
        map.moveLayer(id, overlayAnchor);
      }
    });
  }, [
    activeLoopSatTimes,
    currentObservedDustRaster,
    currentObservedFogRaster,
    field,
    fieldRaster,
    mapReady,
    observedDustEnabled,
    observedFogEnabled,
    polarDate,
    polarSatelliteEnabled,
    radarEnabled,
    satChannel,
    satelliteEnabled
  ]);

  // Atomic ping-pong satellite readiness & retry observer: reveals `pendingSlot` only once EVERY
  // in-view tile has `state === 'loaded'` (NEVER revealing errored/partial tiles) and notifies playback.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !satelliteEnabled) return;

    const inspectSourceTiles = (m: MapLibreMap, sourceId: string) => {
      const styleAny = (m as unknown as {
        style?: { tileManagers?: Record<string, { _inViewTiles?: { getAllTiles?: () => Array<{ state?: string }> } }> };
      }).style;
      const tiles = styleAny?.tileManagers?.[sourceId]?._inViewTiles?.getAllTiles?.();
      if (!Array.isArray(tiles)) return null;
      let loaded = 0;
      let errored = 0;
      let pending = 0;
      for (const tile of tiles) {
        if (tile.state === 'loaded') loaded += 1;
        else if (tile.state === 'errored') errored += 1;
        else pending += 1;
      }
      return { total: tiles.length, loaded, errored, pending };
    };

    const evaluateSatelliteLoad = (ev?: { sourceId?: string; tile?: unknown }) => {
      const m = mapRef.current;
      const info = satActiveInfoRef.current;
      if (!m) return;

      if (info.pendingSlot !== null) {
        const pendingSlot = info.pendingSlot;
        const pendingSourceId = SAT_SLOT_SOURCES[pendingSlot];
        const pendingLayerId = SAT_SLOT_LAYERS[pendingSlot];
        if (!info.pendingUrl || !m.getSource(pendingSourceId) || !m.getLayer(pendingLayerId)) return;
        if (ev?.sourceId === pendingSourceId && ev.tile) {
          info.pendingSawTile = true;
        }
        const loadedNow = m.isSourceLoaded(pendingSourceId);
        if (!loadedNow) {
          setSatTilesLoading(true);
          return;
        }
        const tileStats = inspectSourceTiles(m, pendingSourceId);
        if (tileStats) {
          if (tileStats.total === 0 || tileStats.pending > 0) {
            setSatTilesLoading(true);
            return;
          }
          if (tileStats.errored > 0) {
            info.pendingErrorCount = Math.max(info.pendingErrorCount, tileStats.errored);
            info.pendingSawTile = true;
          }
        }
        if (!info.pendingSawTile) return;
        if (info.pendingErrorCount > 0) {
          // NEVER reveal an incomplete cropped frame; retry missing tiles cleanly while frontSlot stays visible.
          if (info.pendingRetryCount < 2) {
            info.pendingRetryCount += 1;
            info.pendingErrorCount = 0;
            info.pendingSawTile = false;
            setSatTilesLoading(true);
            const retryUrl = info.pendingUrl;
            if (satRetryTimerRef.current) window.clearTimeout(satRetryTimerRef.current);
            satRetryTimerRef.current = window.setTimeout(() => {
              const cur = mapRef.current;
              const curInfo = satActiveInfoRef.current;
              const src = cur?.getSource(pendingSourceId) as RasterTileSource | undefined;
              if (cur && src && curInfo.pendingSlot === pendingSlot && curInfo.pendingUrl === retryUrl && typeof src.setTiles === 'function') {
                src.setTiles([retryUrl]);
              }
            }, 750);
          } else {
            // Exhausted retries: drop the failed pending slot without clearing any already-visible frontSlot.
            if (m.getLayer(pendingLayerId)) m.removeLayer(pendingLayerId);
            if (m.getSource(pendingSourceId)) m.removeSource(pendingSourceId);
            info.pendingSlot = null;
            info.pendingUrl = '';
            info.pendingSawTile = false;
            setSatTilesLoading(false);
            // Only show the "unavailable" banner if nothing is currently displayed on screen.
            setSatTileFailed(info.frontSlot === null);
            satRevealNotifyRef.current?.();
          }
          return;
        }

        // All viewport tiles succeeded (0 errored, 0 pending): atomic swap pendingSlot -> frontSlot!
        const oldFront = info.frontSlot;
        m.setPaintProperty(pendingLayerId, 'raster-opacity', info.targetOpacity);
        info.frontSlot = pendingSlot;
        info.frontUrl = info.pendingUrl;
        info.frontChannel = info.pendingChannel;
        info.pendingSlot = null;
        info.pendingUrl = '';
        info.pendingSawTile = false;
        info.pendingErrorCount = 0;
        info.pendingRetryCount = 0;
        if (oldFront !== null && oldFront !== pendingSlot) {
          if (m.getLayer(SAT_SLOT_LAYERS[oldFront])) m.removeLayer(SAT_SLOT_LAYERS[oldFront]);
          if (m.getSource(SAT_SLOT_SOURCES[oldFront])) m.removeSource(SAT_SLOT_SOURCES[oldFront]);
        }
        setSatTilesLoading(false);
        setSatTileFailed(false);
        satRevealNotifyRef.current?.();
        return;
      }

      if (info.frontSlot !== null) {
        const frontSourceId = SAT_SLOT_SOURCES[info.frontSlot];
        if (m.getSource(frontSourceId)) {
          const ready = m.isSourceLoaded(frontSourceId);
          setSatTilesLoading(!ready);
          if (ready) {
            setSatTileFailed(false);
            satRevealNotifyRef.current?.();
          }
        }
      }
    };

    const onSourceData = (ev: { sourceId?: string; tile?: unknown }) => {
      if (ev.sourceId !== SAT_SLOT_SOURCES[0] && ev.sourceId !== SAT_SLOT_SOURCES[1]) return;
      evaluateSatelliteLoad(ev);
    };
    const onIdle = () => {
      const info = satActiveInfoRef.current;
      if (info.pendingSlot !== null) {
        const pendingSourceId = SAT_SLOT_SOURCES[info.pendingSlot];
        const stats = inspectSourceTiles(map, pendingSourceId);
        if (
          map.getSource(pendingSourceId)
          && map.isSourceLoaded(pendingSourceId)
          && info.pendingErrorCount === 0
          && (!stats || (stats.total > 0 && stats.errored === 0 && stats.pending === 0))
        ) {
          info.pendingSawTile = true;
        }
      }
      evaluateSatelliteLoad();
    };
    const onZoomOrMove = () => {
      const m = mapRef.current;
      const info = satActiveInfoRef.current;
      const activeSlot = info.pendingSlot ?? info.frontSlot;
      if (m && activeSlot !== null) {
        const srcId = SAT_SLOT_SOURCES[activeSlot];
        if (m.getSource(srcId) && !m.isSourceLoaded(srcId)) {
          setSatTilesLoading(true);
        }
      }
    };
    const onTileError = (ev: { sourceId?: string; error?: { name?: string; message?: string } }) => {
      const info = satActiveInfoRef.current;
      if (info.pendingSlot === null || ev.sourceId !== SAT_SLOT_SOURCES[info.pendingSlot]) return;
      if (!mapRef.current?.getSource(ev.sourceId)) return;
      // MapLibre only emits `error` when a live tile actually transitioned to `state = 'errored'`.
      info.pendingErrorCount += 1;
      info.pendingSawTile = true;
    };

    map.on('sourcedata', onSourceData);
    map.on('idle', onIdle);
    map.on('zoomstart', onZoomOrMove);
    map.on('movestart', onZoomOrMove);
    map.on('error', onTileError);
    return () => {
      if (satRetryTimerRef.current) {
        window.clearTimeout(satRetryTimerRef.current);
        satRetryTimerRef.current = null;
      }
      map.off('sourcedata', onSourceData);
      map.off('idle', onIdle);
      map.off('zoomstart', onZoomOrMove);
      map.off('movestart', onZoomOrMove);
      map.off('error', onTileError);
    };
  }, [mapReady, satelliteEnabled]);

  // Lightning (Now = live MTG-LI flashes; Forecast = multi-model CAPE shader).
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
      const raster = lightningRaster(mtgTimes.lightning, 0);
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
        paint: { 'raster-opacity': raster.opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
      }, firstBaseLabelLayer(map));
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
    if (useShaderCape && capeShader && cloudManifest && resolvedCapeGrid) {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (map.getSource(sourceId)) map.removeSource(sourceId);
      const gridBFile = resolvedCapeGrid.file;
      const imageKey = `${cloudManifest.run}:${gridBFile}`;
      const cached = getCachedGlobalGridImage(cloudManifest, gridBFile);
      let cancelled = false;
      const prefetchNextCape = () => {
        const nextHour = futureHours[(safeHourIndex + 1) % futureHours.length];
        if (nextHour > 0) {
          prefetchGlobalGridImage(cloudManifest, cloudFrameFor(cloudManifest, nextHour, nowHourMs), 'cape', effectiveGlobalModel);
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
            if (globalCapeFrame?.cape) {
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
  }, [capePlan, cloudManifest, effectiveGlobalModel, forecastHour, futureHours, globalCapeFrame, lightningEnabled, mapReady, mtgTimes.lightning, nowHourMs, resolvedCapeGrid, safeHourIndex, useGlobalCape, useShaderCape]);

  // 500 hPa geopotential height contour lines (when field === 'z500').
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const expectedZ500Key = needsZ500Contours && cloudManifest && resolvedPressureFile
      ? `${cloudManifest.run}:${resolvedPressureFile}`
      : '';
    const z500Data = expectedZ500Key && globalPressureData?.key === expectedZ500Key
      ? globalPressureData.frame.z500
      : undefined;
    const showZ500 = needsZ500Contours && !!z500Data?.features?.length;
    ['z500-contours-casing', 'z500-contours-line', 'z500-contours-label'].forEach((id) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', showZ500 ? 'visible' : 'none');
    });
    if (showZ500 && z500Data) {
      (map.getSource('z500-contours') as GeoJSONSource | undefined)?.setData(z500Data as never);
    }
  }, [cloudManifest, globalPressureData, mapReady, needsZ500Contours, resolvedPressureFile]);

  // Pressure isobars, H/L centres & regional+global storm tracks.
  const pressureGrid = !useGlobalPressure && fieldPlan?.type === 'grid' && gridField === 'pressure' ? fieldPlan.grid : null;
  const pressureT = !useGlobalPressure && fieldPlan?.type === 'grid' && gridField === 'pressure' ? fieldPlan.t : -1;
  const pressureTracks = useMemo<PressureTrack[]>(() => {
    if (!pressureGrid) return [];
    const now = pressureGrid.times.findIndex((time) => time.startsWith(new Date(nowHourMs).toISOString().slice(0, 13)));
    const start = Math.max(0, now);
    return buildTracks(pressureGrid, start, start + 72);
  }, [nowHourMs, pressureGrid]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const expectedMslKey = showGlobalPressureIsobars && cloudManifest && resolvedPressureFile
      ? `${cloudManifest.run}:${resolvedPressureFile}`
      : '';
    const activeGlobalMsl = expectedMslKey && globalPressureData && globalPressureData.key === expectedMslKey
      ? globalPressureData.frame
      : null;
    const showGlobal = showGlobalPressureIsobars && !!activeGlobalMsl && !!globalFieldFrame;
    const showGrid = !useGlobalPressure && !!pressureGrid && pressureT >= 0;
    const showIsobars = showGlobal || showGrid;
    const showTracks = (useGlobalPressure && showGlobal) || showGrid;
    ['isobars-casing', 'isobars-line', 'isobars-label',
      'isobars-minor-casing', 'isobars-minor-line', 'isobars-minor-label',
      'pressure-centres-label']
      .forEach((id) => {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', showIsobars ? 'visible' : 'none');
      });
    ['pressure-tracks-line', 'pressure-tracks-dots', 'pressure-tracks-labels', 'pressure-tracks-arrow']
      .forEach((id) => {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', showTracks ? 'visible' : 'none');
      });
    if (!showIsobars) return;
    const locale = language === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB';
    const when = (iso: string) =>
      `${new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Amman' }).format(new Date(iso))} GMT+3`;

    if (showGlobal && activeGlobalMsl && globalFieldFrame) {
      const currentStep = globalFieldFrame.step;
      const visibleTracks = useGlobalPressure
        ? (regionalPressureZoom
          ? globalPressureTracks
          : globalPressureTracks.filter((tr) => tr.tier !== 'regional'))
        : [];
      const visibleCentres = regionalPressureZoom
        ? activeGlobalMsl.centres
        : activeGlobalMsl.centres.filter((c) => c.tier !== 'regional');

      (map.getSource('isobars') as GeoJSONSource | undefined)?.setData(activeGlobalMsl.isobars as never);
      (map.getSource('pressure-centres') as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: visibleCentres.map((centre) => {
          const track = visibleTracks.find((candidate) => {
            const point = candidate.points.find((pt) => pt.step === currentStep);
            return candidate.kind === centre.kind && point && Math.hypot(point.lat - centre.lat, point.lon - centre.lon) < 2.8;
          });
          const later = track?.points.find((pt) => pt.step >= currentStep + 6 && pt.step <= currentStep + 12);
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
              tier: centre.tier ?? 'major',
              label: `${centre.kind === 'low' ? (language === 'ar' ? 'منخفض L' : 'L') : (language === 'ar' ? 'مرتفع H' : 'H')}\n${centre.hPa}${trend}`
            }
          };
        })
      });

      const features: Array<Record<string, unknown>> = [];
      visibleTracks.forEach((track) => {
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
            tier: 'major',
            label: `${centre.kind === 'low' ? (language === 'ar' ? 'منخفض L' : 'L') : (language === 'ar' ? 'مرتفع H' : 'H')}\n${centre.hPa}${trend}`
          }
        };
      })
    });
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
  }, [cloudManifest, globalFieldFrame, globalPressureData, globalPressureTracks, language, mapReady, pressureGrid, pressureT, pressureTracks, regionalPressureZoom, resolvedPressureFile, showGlobalPressureIsobars, useGlobalPressure]);

  // Clear stale errors when switching field/step/overlay.
  useEffect(() => { setError(''); }, [field, forecastHour, satelliteEnabled, satChannel, lightningEnabled, radarEnabled]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const onError = (event: { sourceId?: string; error?: { name?: string; message?: string } }) => {
      const aborted = event.error?.name === 'AbortError' || /abort/i.test(event.error?.message ?? '');
      const isLiveSatSlot = event.sourceId === SAT_SLOT_SOURCES[0] || event.sourceId === SAT_SLOT_SOURCES[1];
      if (!aborted && !isLiveSatSlot && event.sourceId && /weather-field|weather-grid|polar-satellite|observed-dust|observed-fog|radar|lightning/.test(event.sourceId)
        && mapRef.current?.getSource(event.sourceId)) {
        setError(language === 'ar' ? 'تعذر تحميل جزء من طبقة الطقس لهذا الوقت' : 'Part of the weather layer failed for this time');
      }
    };
    map.on('error', onError);
    return () => { map.off('error', onError); };
  }, [language, mapReady]);

  // Active tropical cyclones.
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

  // Unified, rock-solid playback engine:
  //   - Radar mode: loops past + nowcast frames (never falls back to forecastHourIndex while loading!)
  //   - Satellite loop mode: loops 7 frames over the past 2 hours
  //   - Forecast mode (ALL fields incl. pressure & ptype): advances cleanly through the unified `futureHours`!
  const playbackBusyRef = useRef(false);
  playbackBusyRef.current = shaderFieldLoading;

  useEffect(() => {
    if (!playing) return;
    let cancelled = false;

    if (radarEnabled) {
      if (radarFrames.length < 2) return;
      const delay = Math.round(620 / playSpeed);
      playTimerRef.current = window.setInterval(() => {
        setRadarFrameIndex((index) => (index + 1) % radarFrames.length);
      }, delay);
      return () => { if (playTimerRef.current) window.clearInterval(playTimerRef.current); };
    }

    if (satLoopActive) {
      if (satHistory.length < 2) return;
      const holdDelay = Math.round(750 / playSpeed);
      const maxWaitMs = 12000;
      let expectedUrl = '';
      let waitStartedAt = 0;
      let advanceTimer: number | null = null;
      let pollTimer: number | null = null;
      let prefetchedKey = '';

      const clearTimers = () => {
        if (advanceTimer) {
          window.clearTimeout(advanceTimer);
          advanceTimer = null;
        }
        if (pollTimer) {
          window.clearTimeout(pollTimer);
          pollTimer = null;
        }
      };

      // Single session-scoped AbortController: NEVER abort in-flight prefetches of upcoming frames
      // while playback continues on the same channel (only abort when playback stops or channel changes).
      satPrefetchAbortRef.current?.abort();
      const sessionPrefetchCtrl = new AbortController();
      satPrefetchAbortRef.current = sessionPrefetchCtrl;
      const warmedFrames = new Set<string>();

      const prefetchUpcoming = (fromIdx: number) => {
        const m = mapRef.current;
        if (!m || cancelled || sessionPrefetchCtrl.signal.aborted) return;
        const b = m.getBounds();
        const zoom = m.getZoom();
        const zBucket = Math.floor(zoom);
        const bounds = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() };
        const offsets = [1, 2].filter((o) => o < satHistory.length);
        (async () => {
          for (const off of offsets) {
            if (cancelled || sessionPrefetchCtrl.signal.aborted) break;
            const targetIdx = (fromIdx + off) % satHistory.length;
            const warmKey = `${satChannel}:${zBucket}:${targetIdx}`;
            if (warmedFrames.has(warmKey)) continue;
            warmedFrames.add(warmKey);
            const nextTimes = satHistory[targetIdx];
            const nextUrl = satelliteRaster(nextTimes, satChannel).tileUrl;
            if (!nextUrl) continue;
            await prefetchSatelliteViewport(nextUrl, zoom, bounds, 7, sessionPrefetchCtrl.signal);
          }
        })().catch(() => undefined);
      };

      const isCurrentFrameComplete = () => {
        const m = mapRef.current;
        const info = satActiveInfoRef.current;
        if (!m || info.pendingSlot !== null || info.frontSlot === null || !info.frontUrl) return false;
        if (expectedUrl && info.frontUrl !== expectedUrl) return false;
        const srcId = SAT_SLOT_SOURCES[info.frontSlot];
        return !!m.getSource(srcId) && m.isSourceLoaded(srcId);
      };

      const stepTick = (isFirstTick = false) => {
        if (cancelled) return;
        clearTimers();
        if (isCurrentFrameComplete()) {
          expectedUrl = '';
          waitStartedAt = 0;
          const curIdx = safeSatFrameIndexRef.current;
          const key = `${satChannel}:${curIdx}`;
          if (prefetchedKey !== key) {
            prefetchedKey = key;
            prefetchUpcoming(curIdx);
          }
          advanceTimer = window.setTimeout(() => {
            if (cancelled) return;
            const cur = safeSatFrameIndexRef.current;
            const nextIdx = (cur + 1) % satHistory.length;
            expectedUrl = satelliteRaster(satHistory[nextIdx], satChannel).tileUrl;
            waitStartedAt = Date.now();
            setSatFrameIndex(nextIdx >= satHistory.length - 1 ? null : nextIdx);
            pollTimer = window.setTimeout(() => stepTick(false), 90);
          }, isFirstTick ? Math.min(350, holdDelay) : holdDelay);
          return;
        }

        // Wait cleanly for the active frame to finish loading & reveal (NEVER abort mid-flight!).
        if (!waitStartedAt) waitStartedAt = Date.now();
        const info = satActiveInfoRef.current;
        const failedAndDropped = !!expectedUrl && info.pendingSlot === null && info.frontUrl !== expectedUrl && Date.now() - waitStartedAt > 1200;
        if (failedAndDropped || Date.now() - waitStartedAt >= maxWaitMs) {
          const cur = safeSatFrameIndexRef.current;
          const nextIdx = (cur + 1) % satHistory.length;
          expectedUrl = satelliteRaster(satHistory[nextIdx], satChannel).tileUrl;
          waitStartedAt = Date.now();
          setSatFrameIndex(nextIdx >= satHistory.length - 1 ? null : nextIdx);
        }
        pollTimer = window.setTimeout(() => stepTick(false), 120);
      };

      satRevealNotifyRef.current = () => {
        if (!cancelled && !advanceTimer) {
          stepTick(false);
        }
      };

      stepTick(true);
      return () => {
        cancelled = true;
        satRevealNotifyRef.current = null;
        satPrefetchAbortRef.current?.abort();
        satPrefetchAbortRef.current = null;
        clearTimers();
      };
    }

    // Forecast timeline playback: wait briefly if frame is loading (max 2.2s), then advance cleanly.
    const stepDelay = Math.round((field === 'pressure' ? 700 : 1050) / playSpeed);
    let waited = 0;
    const schedule = () => {
      if (cancelled) return;
      playTimerRef.current = window.setTimeout(() => {
        if (cancelled) return;
        if (playbackBusyRef.current && waited < 2200) {
          waited += 220;
          schedule();
          return;
        }
        waited = 0;
        setForecastHourIndex((index) => (index + 1) % Math.max(1, futureHours.length));
        schedule();
      }, waited > 0 ? 220 : stepDelay);
    };
    schedule();
    return () => {
      cancelled = true;
      if (playTimerRef.current) window.clearTimeout(playTimerRef.current);
    };
  }, [field, futureHours.length, playSpeed, playing, radarEnabled, radarFrames.length, satChannel, satHistory, satLoopActive]);

  // Source, time & legend strings — strictly formatted in Amman time (Asia/Amman · GMT+3)
  // with full weekday + date on every forecast step and dynamic actual horizon matching data!
  const MAP_TIME_ZONE = 'Asia/Amman';
  const tzLabel = language === 'ar' ? 'توقيت عمّان GMT+3' : 'Amman GMT+3';
  const locale = language === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB';
  const clock = (iso?: string) => iso
    ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: MAP_TIME_ZONE }).format(new Date(iso))
    : '';
  const clockTz = (iso?: string) => (iso ? `${clock(iso)} (${tzLabel})` : '');
  const dayClock = (iso?: string) => iso
    ? new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: MAP_TIME_ZONE }).format(new Date(iso))
    : '';
  const dayClockTz = (iso?: string) => (iso ? `${dayClock(iso)} (${tzLabel})` : '');
  const dayName = (iso?: string) => iso
    ? new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'short', timeZone: MAP_TIME_ZONE }).format(new Date(iso))
    : '';
  const maxForecastHour = futureHours[futureHours.length - 1] ?? 72;
  const maxForecastDays = Math.floor(maxForecastHour / 24);
  const maxRemHours = maxForecastHour % 24;
  const horizonLabelAr = maxForecastHour === 240
    ? 'حتى 10 أيام (+240 س)'
    : maxRemHours === 0
      ? `حتى ${maxForecastDays} أيام (+${maxForecastHour} س)`
      : `حتى ${maxForecastDays} أيام و${maxRemHours} س (+${maxForecastHour} س)`;
  const horizonLabelEn = maxForecastHour === 240
    ? 'up to 10 days (+240 h)'
    : maxRemHours === 0
      ? `up to ${maxForecastDays} days (+${maxForecastHour} h)`
      : `up to ${maxForecastDays}d ${maxRemHours}h (+${maxForecastHour} h)`;

  const rawActiveSatTimes: SatTimes = Object.keys(activeLoopSatTimes).length ? activeLoopSatTimes : satTimes;
  const activeSatTimes: SatTimes = satChannel === 'wv' && rawActiveSatTimes.mtgWv
    ? { ...rawActiveSatTimes, mtg: rawActiveSatTimes.mtgWv }
    : rawActiveSatTimes;
  const shownSats = viewSats.filter((key) => activeSatTimes[key]);
  const centerSat = primarySatelliteAt(
    mapRef.current?.getCenter().lng ?? location.lon,
    mapRef.current?.getCenter().lat ?? location.lat,
    activeSatTimes
  );
  const rawCenterSatTime = centerSat.time ?? oldestSatelliteTime(shownSats, activeSatTimes);
  const activeCenterSatKey = centerSat.key ?? centerSatKey;
  // In live (non-loop) mode, never allow a satellite's own displayed frame timestamp to regress backward,
  // while keeping each satellite's clock independent when panning across regions.
  const oldestSat = (() => {
    if (!isLatestSatFrame) return rawCenterSatTime;
    const monoKey = `${satChannel}:${activeCenterSatKey}`;
    const prev = monotonicLiveSatTimeRef.current[monoKey];
    if (rawCenterSatTime && (!prev || Date.parse(rawCenterSatTime) >= Date.parse(prev))) {
      monotonicLiveSatTimeRef.current[monoKey] = rawCenterSatTime;
      return rawCenterSatTime;
    }
    return prev ?? rawCenterSatTime;
  })();

  // Actual displayed loop duration label computed strictly from first..last frame timestamps.
  const satLoopSpanLabel = (() => {
    if (satHistory.length < 2) return language === 'ar' ? 'آخر ساعتين' : '2h';
    const firstF = satHistory[0];
    const lastF = satHistory[satHistory.length - 1];
    const t0 = Date.parse((satChannel === 'wv' ? firstF.mtgWv : firstF.mtg) ?? firstF.mtg ?? firstF.iodc ?? '');
    const t1 = Date.parse((satChannel === 'wv' ? lastF.mtgWv : lastF.mtg) ?? lastF.mtg ?? lastF.iodc ?? '');
    const mins = Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0 ? Math.round((t1 - t0) / 60000) : 120;
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    if (language === 'ar') {
      if (hrs === 2 && rem === 0) return 'آخر ساعتين';
      if (hrs === 1 && rem === 0) return 'آخر ساعة';
      if (hrs >= 1 && rem > 0) return `آخر ${hrs === 1 ? 'ساعة' : `${hrs} س`} و${rem} د`;
      return `آخر ${mins} دقيقة`;
    }
    if (hrs >= 1 && rem === 0) return `${hrs}h`;
    if (hrs >= 1) return `${hrs}h ${rem}m`;
    return `${mins}m`;
  })();

  const satChannelShort = satChannel === 'ir'
    ? (language === 'ar' ? 'أشعة تحت حمراء' : 'Enhanced IR')
    : satChannel === 'wv'
      ? (language === 'ar' ? 'بخار الماء' : 'Water vapor')
      : (language === 'ar' ? 'ألوان طبيعية' : 'GeoColour');

  const activeSatRaster = useMemo(
    () => satelliteRaster(activeLoopSatTimes, satChannel),
    [activeLoopSatTimes, satChannel]
  );

  const baseSourceLabel = radarEnabled
    ? (language === 'ar' ? 'رادار الأمطار · رين فيور (رصد + توقع قصير المدى)' : 'Rain radar · RainViewer (past + advection nowcast)')
    : fieldRaster?.observedClouds && shownSats.length
      ? `${language === 'ar' ? 'رصد حقيقي · غيوم من الأقمار الصناعية' : 'Observed · satellite clouds'}: ${satelliteListText(shownSats, activeSatTimes, language)}`
    : fieldRaster
      ? fieldSourceLabel(fieldRaster, language)
      : fieldPlan?.type === 'unavailable'
        ? (language === 'ar' ? fieldPlan.notice.ar : fieldPlan.notice.en)
      : observedDustEnabled
        ? fieldSourceLabel(currentObservedDustRaster, language)
      : observedFogEnabled
        ? fieldSourceLabel(currentObservedFogRaster, language)
      : lightningEnabled
        ? (forecastHour === 0
          ? fieldSourceLabel(lightningRaster(mtgTimes.lightning, 0), language)
          : useGlobalCape
            ? (language === 'ar'
              ? `توقع العواصف الرعدية (CAPE) · ${globalModelLabels(resolvedCapeGrid?.actualModel ?? 'ecmwf', 'ar', globalCapeFrame?.gfsB ? ['ecmwf', 'gfs'] : ['ecmwf']).short}`
              : `Thunderstorm potential (CAPE) · ${globalModelLabels(resolvedCapeGrid?.actualModel ?? 'ecmwf', 'en', globalCapeFrame?.gfsB ? ['ecmwf', 'gfs'] : ['ecmwf']).short}`)
            : capePlan?.type === 'grid' || capePlan?.type === 'loading'
              ? gridSourceLabel('cape', capePlan.model, language)
              : (language === 'ar' ? 'احتمال العواصف الرعدية: تعذّر تحميل التوقع الآن' : 'Thunderstorm potential: forecast unavailable'))
      : satelliteEnabled
        ? (shownSats.length
          ? `${language === 'ar' ? `أقمار صناعية (${satChannelShort})` : `Satellites (${satChannelShort})`}: ${satelliteListText(shownSats, activeSatTimes, language)}`
          : fieldSourceLabel(activeSatRaster, language))
        : polarSatelliteEnabled
          ? fieldSourceLabel(polarSatelliteRaster(polarDate), language)
        : language === 'ar'
          ? 'خريطة الأساس'
          : 'Base map';

  const satUnderField = satelliteEnabled && (radarEnabled || observedDustEnabled || observedFogEnabled || !!fieldRaster || lightningEnabled) && oldestSat;
  const mapSourceLabel = satUnderField
    ? `${baseSourceLabel} · ${language === 'ar' ? `تحتها قمر صناعي (${satChannelShort} · ${clockTz(oldestSat)})` : `over satellite (${satChannelShort} · ${clockTz(oldestSat)})`}`
    : baseSourceLabel;

  const alsoDrawn: string[] = [];
  const primary = radarEnabled ? 'radar' : fieldRaster || fieldPlan?.type === 'unavailable' ? 'field' : observedDustEnabled ? 'obsDust' : observedFogEnabled ? 'obsFog' : lightningEnabled ? 'lightning' : satelliteEnabled ? 'satellite' : polarSatelliteEnabled ? 'polar' : 'base';
  const capeAvailable = useGlobalCape || capePlan?.type === 'grid' || capePlan?.type === 'loading';
  if (polarSatelliteEnabled && primary !== 'polar') {
    alsoDrawn.push(language === 'ar' ? `القمر القطبي (${polarDate || 'يومي'})` : `polar satellite (${polarDate || 'daily'})`);
  }
  if (observedDustEnabled && primary !== 'obsDust') {
    alsoDrawn.push(language === 'ar' ? 'رصد الغبار العالمي (5 أقمار)' : 'global observed dust (5 satellites)');
  }
  if (observedFogEnabled && primary !== 'obsFog') {
    alsoDrawn.push(language === 'ar' ? 'رصد الضباب بالقمر الصناعي (Meteosat-12/9)' : 'observed satellite fog (Meteosat-12/9)');
  }
  if (fieldRaster && primary !== 'field') alsoDrawn.push(fieldSourceLabel(fieldRaster, language));
  if (pressureOverlayEnabled && field !== 'pressure') {
    alsoDrawn.push(language === 'ar' ? 'خطوط الضغط ومراكز L/H' : 'pressure isobars & L/H');
  }
  if (lightningEnabled && primary !== 'lightning') {
    alsoDrawn.push(forecastHour === 0
      ? (language === 'ar'
        ? `البروق المرصودة${mtgTimes.lightning ? ` (${clockTz(mtgTimes.lightning)})` : ''}`
        : `observed lightning${mtgTimes.lightning ? ` (${clockTz(mtgTimes.lightning)})` : ''}`)
      : capeAvailable
        ? (language === 'ar' ? 'احتمال العواصف الرعدية (CAPE)' : 'thunderstorm potential (CAPE)')
        : (language === 'ar' ? 'احتمال العواصف (تعذّر التحميل)' : 'thunderstorm potential (unavailable)'));
  }
  const alsoDrawnText = alsoDrawn.length
    ? `${language === 'ar' ? 'ومعها: ' : 'Also shown: '}${alsoDrawn.join(language === 'ar' ? '، ' : ', ')}`
    : '';

  const globalFieldNotice = (): Notice | undefined => {
    if (!useGlobalField) return undefined;
    if (useGlobalFieldFallback && forecastSource in GRID_MODELS) {
      const m = forecastSource as GridModelKey;
      return {
        ar: `تعذّر تحميل ${modelName(m, 'ar')} الآن، فعرضنا النموذج العالمي بدلًا منه`,
        en: `Couldn't load ${modelName(m, 'en')} right now — showing global model instead`
      };
    }
    if (requestedGlobalModel === 'icon' && iconOutsideDomain) {
      return {
        ar: 'المنطقة المعروضة خارج نطاق ICON-EU (أوروبا وشرق المتوسط)؛ عُرض تجميع ECMWF + GFS بدلًا منه',
        en: 'Active region is outside ICON-EU domain (Europe & East Med); showing ECMWF + GFS blend instead'
      };
    }
    if (requestedGlobalModel === 'icon' && actualGlobalModel !== 'icon') {
      return {
        ar: 'نموذج ICON-EU يغطي الحقول السطحية والضغط فوق أوروبا وشرق المتوسط حتى +120 ساعة فقط؛ عُرض ECMWF الأوروبي لهذا الحقل/الوقت',
        en: 'ICON-EU covers surface & MSLP fields over Europe/East Med up to +120 h only; showing ECMWF for this field/step'
      };
    }
    if (requestedGlobalModel === 'blend' && actualGlobalModel === 'blend') {
      const joined = blendParticipantNames(blendParticipants);
      return {
        ar: `تجميع فعلي للنماذج المتوفرة لهذه المنطقة والوقت فقط (${joined})`,
        en: `True consensus of models with real data for this region & step (${joined})`
      };
    }
    if (requestedGlobalModel === 'blend' && actualGlobalModel !== 'blend') {
      const drawn = globalModelLabels(actualGlobalModel, language, blendParticipants).short;
      return {
        ar: `لهذا الحقل مصدر عالمي واحد متاح حاليًا (${drawn})`,
        en: `Single global source available for this field (${drawn})`
      };
    }
    return undefined;
  };

  const sourceNotice: Notice | undefined = radarEnabled
    ? singleSourceNotice('radar', forecastSource)
    : field !== 'none'
      ? (field === 'dust' && hasGlobalDust
        ? singleSourceNotice('dustGlobal', forecastSource)
        : field === 'aerosol' && hasGlobalAerosol
          ? singleSourceNotice('aerosolGlobal', forecastSource)
          : field === 'fog'
            ? singleSourceNotice('fogForecast', forecastSource)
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
      : observedDustEnabled
        ? singleSourceNotice('dust', forecastSource)
        : observedFogEnabled
          ? singleSourceNotice('fogObserved', forecastSource)
          : lightningEnabled
            ? (forecastHour === 0 ? singleSourceNotice('lightningNow', forecastSource) : capePlan?.notice)
            : satelliteEnabled
              ? singleSourceNotice('satellite', forecastSource)
              : polarSatelliteEnabled
                ? singleSourceNotice('polarSatellite', forecastSource)
                : undefined;
  const sourceNoticeText = sourceNotice ? (language === 'ar' ? sourceNotice.ar : sourceNotice.en) : '';

  const activeFieldOption = fieldOptions.find((option) => option.key === field);
  const activeLightningRaster = lightningRaster(mtgTimes.lightning, forecastHour);
  const satHasLegend = satelliteEnabled && !!activeSatRaster.legend;

  const pressureOverlayLegend: MapLegend = {
    kind: 'pressure',
    unitAr: 'هكتوباسكال',
    unitEn: 'hPa',
    noteAr: 'خطوط الضغط كل 4 هكتوباسكال (وكل 2 عند التقريب) · L أحمر = منخفض، H أزرق = مرتفع',
    noteEn: 'Isobars every 4 hPa (2 hPa zoomed) · Red L = low, blue H = high'
  };

  const activeMapLegend = radarEnabled
    ? radarLegend
    : fieldRaster?.legend
      ? fieldRaster.legend
      : observedDustEnabled
        ? currentObservedDustRaster.legend
        : observedFogEnabled
          ? currentObservedFogRaster.legend
          : lightningEnabled
            ? activeLightningRaster.legend
            : satHasLegend
              ? activeSatRaster.legend
              : pressureOverlayEnabled
                ? pressureOverlayLegend
                : undefined;

  const extraLegends: Array<{ title: string; legend: MapLegend }> = [];
  if (radarEnabled && fieldRaster?.legend && activeFieldOption) {
    extraLegends.push({ title: language === 'ar' ? activeFieldOption.ar : activeFieldOption.en, legend: fieldRaster.legend });
  }
  if (pressureOverlayEnabled && field !== 'pressure' && activeMapLegend !== pressureOverlayLegend) {
    extraLegends.push({ title: language === 'ar' ? 'خطوط الضغط' : 'Pressure isobars', legend: pressureOverlayLegend });
  }
  if (observedDustEnabled && activeMapLegend !== currentObservedDustRaster.legend && currentObservedDustRaster.legend) {
    extraLegends.push({ title: t.dustLayer, legend: currentObservedDustRaster.legend });
  }
  if (observedFogEnabled && activeMapLegend !== currentObservedFogRaster.legend && currentObservedFogRaster.legend) {
    extraLegends.push({ title: t.fogSatellite, legend: currentObservedFogRaster.legend });
  }
  if (lightningEnabled && activeMapLegend !== activeLightningRaster.legend && activeLightningRaster.legend) {
    extraLegends.push({ title: t.lightning, legend: activeLightningRaster.legend });
  }
  if (satHasLegend && activeSatRaster.legend && activeMapLegend !== activeSatRaster.legend) {
    extraLegends.push({ title: satChannelShort, legend: activeSatRaster.legend });
  }

  const activeLegendTitle = radarEnabled
    ? (language === 'ar' ? 'رادار الأمطار' : 'Rain radar')
    : fieldRaster?.legend && activeFieldOption
      ? (language === 'ar' ? activeFieldOption.ar : activeFieldOption.en)
      : observedDustEnabled
        ? t.dustLayer
        : observedFogEnabled
          ? t.fogSatellite
          : lightningEnabled
            ? t.lightning
            : satHasLegend
              ? satChannelShort
              : pressureOverlayEnabled
                ? (language === 'ar' ? 'خطوط الضغط' : 'Pressure isobars')
                : '';

  const activeRadarFrame = radarFrames[Math.min(radarFrameIndex, Math.max(0, radarFrames.length - 1))];
  const radarTimeIso = activeRadarFrame ? new Date(activeRadarFrame.time * 1000).toISOString() : '';
  const radarTime = radarTimeIso ? `${clock(radarTimeIso)} GMT+3` : '';
  const radarTimeFull = radarTimeIso ? dayClockTz(radarTimeIso) : '';
  const radarFrameBadge = activeRadarFrame
    ? (activeRadarFrame.kind === 'nowcast'
      ? (language === 'ar' ? `توقع قصير المدى (+${(activeRadarFrame.step ?? 1) * 10} د)` : `Nowcast (+${(activeRadarFrame.step ?? 1) * 10}m)`)
      : (language === 'ar' ? 'رصد رادار فعلي' : 'Observed radar'))
    : '';

  const activeLegendBaseNote = radarEnabled
    ? (radarTimeFull ? `${radarFrameBadge} · ${radarTimeFull}` : undefined)
    : fieldRaster?.legend
      ? (language === 'ar' ? fieldRaster.noteAr : fieldRaster.noteEn)
      : observedDustEnabled
        ? (language === 'ar' ? currentObservedDustRaster.noteAr : currentObservedDustRaster.noteEn)
        : observedFogEnabled
          ? (language === 'ar' ? currentObservedFogRaster.noteAr : currentObservedFogRaster.noteEn)
          : lightningEnabled
            ? (language === 'ar' ? activeLightningRaster.noteAr : activeLightningRaster.noteEn)
            : satHasLegend
              ? (language === 'ar' ? activeSatRaster.noteAr : activeSatRaster.noteEn)
              : undefined;

  const gridHourIso = new Date(mapStepTime(forecastHour, nowHourMs)).toISOString();
  const nowFlooredHourIso = new Date(nowHourMs).toISOString();
  const satelliteImageText = (iso?: string) => iso
    ? (language === 'ar' ? `صورة القمر: ${clockTz(iso)}` : `Satellite image: ${clockTz(iso)}`)
    : (language === 'ar' ? 'جاري جلب آخر صورة…' : 'Loading the latest image…');
  const satelliteTimeText = oldestSat
    ? (shownSats.length > 1
      ? (language === 'ar' ? `القمر (${satChannelShort}): ${clockTz(oldestSat)}` : `Satellite (${satChannelShort}): ${clockTz(oldestSat)}`)
      : satelliteImageText(oldestSat))
    : satelliteImageText(undefined);

  const shownHour = forecastHour;
  const formatStepBadge = (h: number) => {
    if (h === 0) return language === 'ar' ? 'الآن' : 'Now';
    if (h >= 48 && h % 24 === 0) return language === 'ar' ? `+${h / 24} يوم` : `+${h / 24}d`;
    return language === 'ar' ? `+${h} س` : `+${h}h`;
  };
  // Honest "Now" guard: if a discrete non-interpolated grid frame (e.g. 3-hourly pressure isobars
  // or categorical precip type) hasn't reached the current wall-clock hour yet, label it with its
  // actual frame time explicitly instead of falsely calling an earlier hour "Now"!
  const fieldValidMs = fieldRaster?.validTime ? Date.parse(fieldRaster.validTime) : NaN;
  const isNowAlignedToWallClock =
    shownHour === 0
    && (
      !fieldRaster
      || !!fieldRaster.observedClouds
      || fieldRaster.timeKind === 'daily'
      || !Number.isFinite(fieldValidMs)
      || Math.abs(fieldValidMs - nowHourMs) < 30 * 60000
    );
  const isDiscreteFrameLaggingNow = shownHour === 0 && !isNowAlignedToWallClock && !!fieldRaster?.validTime;
  const forecastTimeLabel = isDiscreteFrameLaggingNow
    ? (language === 'ar' ? 'أقرب إطار متاح' : 'Latest available frame')
    : formatStepBadge(shownHour);
  const timelineStepPillLabel = isDiscreteFrameLaggingNow && fieldRaster?.validTime
    ? (language === 'ar' ? `إطار ${clock(fieldRaster.validTime)}` : `Frame ${clock(fieldRaster.validTime)}`)
    : formatStepBadge(shownHour);

  const rainWindowEnd = fieldRaster?.windowStart && fieldRaster.validTime
    && dayName(fieldRaster.windowStart) !== dayName(fieldRaster.validTime)
    ? dayClockTz(fieldRaster.validTime)
    : clockTz(fieldRaster?.validTime);
  const rainWindowText = fieldRaster?.timeKind === 'window6h' && fieldRaster.windowStart && fieldRaster.validTime
    ? (language === 'ar'
      ? `مجموع المطر من ${dayClock(fieldRaster.windowStart)} إلى ${rainWindowEnd}`
      : `Rain total from ${dayClock(fieldRaster.windowStart)} to ${rainWindowEnd}`)
    : '';

  const mapTimeText = radarEnabled
    ? (radarTimeFull
      ? `${radarFrameBadge} · ${radarTimeFull}`
      : (language === 'ar' ? 'جاري تحميل إطارات الرادار…' : 'Loading radar frames…'))
    : satLoopActive
      ? satelliteTimeText
      : fieldRaster
        ? fieldRaster.observedClouds
          ? `${language === 'ar' ? 'رصد حقيقي' : 'Observed'} · ${satelliteTimeText}`
          : fieldRaster.timeKind === 'window6h'
            ? `${forecastTimeLabel} · ${rainWindowText}`
            : fieldRaster.timeKind === 'daily'
              ? (language === 'ar'
                ? `${forecastTimeLabel} · ذروة ${dayName(fieldRaster.validTime)} (${tzLabel})`
                : `${forecastTimeLabel} · ${dayName(fieldRaster.validTime)} daily peak (${tzLabel})`)
              : `${forecastTimeLabel} · ${dayClockTz(fieldRaster.validTime ?? gridHourIso)}`
        : observedDustEnabled
          ? satelliteImageText(effectiveDustTime)
          : observedFogEnabled
            ? satelliteImageText(effectiveFogTime)
            : lightningEnabled
              ? (forecastHour === 0
                ? (mtgTimes.lightning
                  ? (language === 'ar' ? `بروق مرصودة حتى ${clockTz(mtgTimes.lightning)}` : `Lightning up to ${clockTz(mtgTimes.lightning)}`)
                  : satelliteImageText(undefined))
                : `${forecastTimeLabel} · ${dayClockTz(useGlobalCape && globalCapeFrame ? globalCapeFrame.valid : gridHourIso)}`)
              : satelliteEnabled
                ? satelliteTimeText
                : polarSatelliteEnabled
                  ? (polarDate
                    ? (language === 'ar' ? `صورة يومية للقطبين: ${polarDate} (${tzLabel})` : `Daily polar mosaic: ${polarDate} (${tzLabel})`)
                    : satelliteImageText(undefined))
                  : `${forecastTimeLabel} · ${dayClockTz(nowFlooredHourIso)}`;

  const sharedModelRunIso = (model: WeatherModelKey): string | undefined => {
    const unified = modelRunTimes?.[model];
    if (unified) return unified;
    if (model === 'ecmwf') return cloudManifest?.run;
    if (model === 'gfs') return cloudManifest?.gfsRun ?? cloudManifest?.run;
    if (model === 'icon') return cloudManifest?.iconRun ?? cloudManifest?.run;
    return undefined;
  };
  const runCycleTag = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getUTCHours()).padStart(2, '0')}Z`;
  };
  const runIso = lightningEnabled && !fieldRaster
    ? (forecastHour > 0 ? (useGlobalCape ? sharedModelRunIso('ecmwf') : capePlan?.type === 'grid' ? (sharedModelRunIso(capePlan.model) ?? capePlan.grid.runTime) : undefined) : undefined)
    : fieldRaster?.timeKind === 'instant' || fieldRaster?.timeKind === 'window6h'
      ? (fieldPlan?.type === 'grid' ? (sharedModelRunIso(fieldPlan.model) ?? fieldRaster.runTime) : fieldRaster.runTime)
      : undefined;
  const runText = (() => {
    if (radarEnabled) return '';
    if (useGlobalField && fieldRaster && (fieldRaster.timeKind === 'instant' || fieldRaster.timeKind === 'window6h') && cloudManifest) {
      if (field === 'dust' || field === 'aerosol') {
        const iso = cloudManifest.gefsRun;
        return iso
          ? (language === 'ar' ? `تشغيل النموذج (NOAA GEFS ${runCycleTag(iso)}): ${dayClockTz(iso)}` : `Model run (NOAA GEFS ${runCycleTag(iso)}): ${dayClockTz(iso)}`)
          : '';
      }
      if (field === 'fog') {
        const iso = sharedModelRunIso('gfs') ?? cloudManifest.gfsRun ?? cloudManifest.run;
        return iso
          ? (language === 'ar' ? `تشغيل النموذج (NOAA GFS ${runCycleTag(iso)}): ${dayClockTz(iso)}` : `Model run (NOAA GFS ${runCycleTag(iso)}): ${dayClockTz(iso)}`)
          : '';
      }
      if (field === 'uv') {
        const iso = sharedModelRunIso('gfs') ?? cloudManifest.gfsRun ?? cloudManifest.run;
        return iso
          ? (language === 'ar' ? `تشغيل النموذج (NOAA GFS / DWD ${runCycleTag(iso)}): ${dayClockTz(iso)}` : `Model run (NOAA GFS / DWD ${runCycleTag(iso)}): ${dayClockTz(iso)}`)
          : '';
      }
      if (actualGlobalModel === 'blend' && blendParticipants.length > 1) {
        const entries = blendParticipants
          .map((p) => ({
            name: p === 'ecmwf' ? 'ECMWF' : p === 'gfs' ? 'GFS' : 'ICON',
            iso: sharedModelRunIso(p)
          }))
          .filter((e): e is { name: string; iso: string } => !!e.iso);
        if (entries.length) {
          const allSame = entries.every((e) => e.iso === entries[0].iso);
          if (allSame) {
            const names = entries.map((e) => e.name).join(' + ');
            const cyc = runCycleTag(entries[0].iso);
            return language === 'ar'
              ? `تشغيل النماذج (${names} · ${cyc}): ${dayClockTz(entries[0].iso)}`
              : `Model runs (${names} · ${cyc}): ${dayClockTz(entries[0].iso)}`;
          }
          const detail = entries.map((e) => `${e.name} ${runCycleTag(e.iso)} (${dayClock(e.iso)})`).join(' · ');
          return language === 'ar'
            ? `دورات النماذج: ${detail} (${tzLabel})`
            : `Model runs: ${detail} (${tzLabel})`;
        }
      }
      const singleModelKey: WeatherModelKey =
        actualGlobalModel === 'gfs'
          ? 'gfs'
          : actualGlobalModel === 'icon'
            ? 'icon'
            : 'ecmwf';
      const singleName =
        singleModelKey === 'gfs'
          ? 'NOAA GFS'
          : singleModelKey === 'icon'
            ? 'ICON'
            : 'ECMWF';
      const singleIso = sharedModelRunIso(singleModelKey) ?? runIso;
      if (singleIso) {
        return language === 'ar'
          ? `تشغيل النموذج (${singleName} · ${runCycleTag(singleIso)}): ${dayClockTz(singleIso)}`
          : `Model run (${singleName} · ${runCycleTag(singleIso)}): ${dayClockTz(singleIso)}`;
      }
    }
    if (runIso) {
      const regName = fieldPlan?.type === 'grid'
        ? modelName(fieldPlan.model, language)
        : (lightningEnabled && !fieldRaster && capePlan?.type === 'grid' ? modelName(capePlan.model, language) : '');
      const cyc = runCycleTag(runIso);
      if (regName) {
        return language === 'ar'
          ? `تشغيل النموذج (${regName} · ${cyc}): ${dayClockTz(runIso)}`
          : `Model run (${regName} · ${cyc}): ${dayClockTz(runIso)}`;
      }
      return language === 'ar' ? `تشغيل النموذج (${cyc}): ${dayClockTz(runIso)}` : `Model run (${cyc}): ${dayClockTz(runIso)}`;
    }
    return '';
  })();
  const readingTimeText = fieldRaster?.timeKind === 'window6h'
    ? rainWindowText
    : fieldRaster?.observedClouds
      ? (language === 'ar' ? 'قيمة النموذج لهذه الساعة (الخريطة = رصد القمر)' : 'Model value for this hour (map = satellite)')
      : forecastTimeLabel;
  const activeLegendNote = [
    activeLegendBaseNote,
    !lightningEnabled && fieldRaster?.timeKind === 'window6h' ? rainWindowText : '',
    runText
  ].filter(Boolean).join(' · ') || undefined;

  const activeStepIndex = safeHourIndex;

  // Quick day-jump anchors shown on desktop beside the 10-day slider.
  const quickJumpTargets = useMemo(() => {
    const desired = [0, 24, 72, 120, 168, 240];
    const items: Array<{ hour: number; index: number }> = [];
    for (const target of desired) {
      let bestIdx = -1;
      let bestGap = Infinity;
      futureHours.forEach((h, idx) => {
        const g = Math.abs(h - target);
        if (g < bestGap) {
          bestGap = g;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0 && bestGap <= 6 && !items.some((it) => it.index === bestIdx)) {
        items.push({ hour: futureHours[bestIdx], index: bestIdx });
      }
    }
    return items;
  }, [futureHours]);

  const changeProjection = (mode: ProjectionMode) => {
    setPendingLocation(null);
    if (isCompactMapViewport()) setLayersOpen(false);
    if (mode === projection) {
      const map = mapRef.current;
      if (map) {
        map.flyTo({
          center: [location.lon, location.lat],
          zoom: mode === 'globe' ? globeFitZoom(map) : 5,
          pitch: 0,
          bearing: 0,
          duration: 750
        });
      }
      return;
    }
    projectionFlyPendingRef.current = true;
    setProjection(mode);
  };

  const confirmPendingLocation = () => {
    if (!pendingLocation) return;
    onLocationSelectRef.current(pendingLocation);
    setPendingLocation(null);
  };

  // Dynamic overlay stacking: eliminates ANY overlap between timeline, status bar, legend & zoom controls!
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || typeof ResizeObserver === 'undefined') return;
    let observedLegend: Element | null = null;
    let observedStatus: Element | null = null;
    let observedTimeline: Element | null = null;
    let observedSelection: Element | null = null;
    const resize = new ResizeObserver(() => update());
    const update = () => {
      const shellBox = shell.getBoundingClientRect();
      const isMobile = window.matchMedia('(max-width: 780px)').matches;
      const timeline = shell.querySelector('.map-timeline') as HTMLElement | null;
      const status = shell.querySelector('.map-status') as HTMLElement | null;
      const legendEl = shell.querySelector('.map-color-legend') as HTMLElement | null;
      const selectionCard = shell.querySelector('.map-selection-card') as HTMLElement | null;

      if (timeline !== observedTimeline) {
        if (observedTimeline) resize.unobserve(observedTimeline);
        if (timeline) resize.observe(timeline);
        observedTimeline = timeline;
      }
      if (status !== observedStatus) {
        if (observedStatus) resize.unobserve(observedStatus);
        if (status) resize.observe(status);
        observedStatus = status;
      }
      if (legendEl !== observedLegend) {
        if (observedLegend) resize.unobserve(observedLegend);
        if (legendEl) resize.observe(legendEl);
        observedLegend = legendEl;
      }
      if (selectionCard !== observedSelection) {
        if (observedSelection) resize.unobserve(observedSelection);
        if (selectionCard) resize.observe(selectionCard);
        observedSelection = selectionCard;
      }

      const aboveTimeline = timeline && timeline.offsetParent
        ? Math.round(shellBox.bottom - timeline.getBoundingClientRect().top + (isMobile ? 6 : 10))
        : (isMobile ? 10 : 16);

      // Selection card sits compactly right above the timeline with zero clipping.
      if (selectionCard) {
        selectionCard.style.bottom = `${aboveTimeline}px`;
      }

      // Mobile: when BOTH status & legend are collapsed, dock them side-by-side in one slim row to free map space!
      const bothCollapsedMobile =
        isMobile
        && !!status
        && !!legendEl
        && !!status.offsetParent
        && !!legendEl.offsetParent
        && status.classList.contains('is-collapsed')
        && legendEl.classList.contains('is-collapsed');

      if (status) {
        if (status.classList.contains('is-docked-pair') !== bothCollapsedMobile) {
          status.classList.toggle('is-docked-pair', bothCollapsedMobile);
        }
        status.style.bottom = isMobile ? `${aboveTimeline}px` : '';
      }

      if (legendEl) {
        if (legendEl.classList.contains('is-docked-pair') !== bothCollapsedMobile) {
          legendEl.classList.toggle('is-docked-pair', bothCollapsedMobile);
        }
        if (isMobile) {
          if (bothCollapsedMobile) {
            legendEl.style.bottom = `${aboveTimeline}px`;
          } else {
            const anchorEl = status && status.offsetParent ? status : timeline;
            const baseBottom = anchorEl && anchorEl.offsetParent
              ? Math.round(shellBox.bottom - anchorEl.getBoundingClientRect().top + 6)
              : 10;
            legendEl.style.bottom = `${baseBottom}px`;
          }
        } else {
          legendEl.style.bottom = `${aboveTimeline}px`;
        }
      }

      // Position hint and error pills cleanly under the top status/toolbar on desktop.
      if (!isMobile) {
        const toolbar = shell.querySelector('.map-toolbar') as HTMLElement | null;
        const anchor = status ?? toolbar;
        if (anchor) {
          const below = Math.round(anchor.getBoundingClientRect().bottom - shellBox.top + 8);
          const hint = shell.querySelector('.map-instruction') as HTMLElement | null;
          const errorLine = shell.querySelector('.map-error') as HTMLElement | null;
          if (hint) hint.style.top = `${below}px`;
          if (errorLine) errorLine.style.top = `${below + (hint && hint.offsetParent ? hint.offsetHeight + 6 : 0)}px`;
        }
      }

      const liftControl = (ctrl: HTMLElement | null, blockers: Array<HTMLElement | null>) => {
        if (!ctrl) return;
        ctrl.style.bottom = '';
        const ctrlBox = ctrl.getBoundingClientRect();
        let topLimit = Infinity;
        for (const blocker of blockers) {
          if (!blocker || !blocker.offsetParent) continue;
          const b = blocker.getBoundingClientRect();
          const overlapX = b.left < ctrlBox.right + 4 && b.right > ctrlBox.left - 4;
          if (overlapX && b.bottom > shellBox.bottom - 340) {
            topLimit = Math.min(topLimit, b.top);
          }
        }
        if (Number.isFinite(topLimit)) {
          ctrl.style.bottom = `${Math.round(shellBox.bottom - topLimit + 8)}px`;
        }
      };
      liftControl(shell.querySelector('.maplibregl-ctrl-bottom-left') as HTMLElement | null, [timeline, legendEl, status, selectionCard]);
      liftControl(shell.querySelector('.maplibregl-ctrl-bottom-right') as HTMLElement | null, [timeline, legendEl, status, selectionCard]);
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
      try { await document.exitFullscreen(); } catch { setIsFullscreen(false); }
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
        if (document.fullscreenElement === shell && rect.width >= window.innerWidth - 4 && rect.height >= window.innerHeight - 4) {
          return;
        }
        if (document.fullscreenElement === shell) await document.exitFullscreen().catch(() => undefined);
      } catch {
        // Fall back to viewport-fixed fullscreen.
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
    const timer = window.setTimeout(resizeNow, 120);
    return () => {
      window.clearTimeout(timer);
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

  const expectedMslKey = (showGlobalPressureIsobars || needsZ500Contours) && cloudManifest && resolvedPressureFile
    ? `${cloudManifest.run}:${resolvedPressureFile}`
    : '';
  const globalPressurePending = (showGlobalPressureIsobars || needsZ500Contours)
    && !!expectedMslKey
    && pressureLoadFailedKey !== expectedMslKey
    && (!globalPressureData || globalPressureData.key !== expectedMslKey);

  const activeFieldLoading = field !== 'none' && (
    loadingTileSources.includes('weather-field-source')
    || loadingTileSources.includes('weather-grid-source')
    || shaderFieldLoading
    || waitingForGlobalManifest
    || globalPressurePending
    || fieldPlan?.type === 'loading'
    || (!!tileRaster?.observedClouds && !observedCloudsTileUrl)
  );
  const observedDustLoading = observedDustEnabled && (
    !currentObservedDustRaster.tileUrl
    || loadingTileSources.includes('observed-dust-source')
  );
  const observedFogLoading = observedFogEnabled && (
    !currentObservedFogRaster.tileUrl
    || loadingTileSources.includes('observed-fog-source')
  );
  const radarLoading = radarEnabled && (
    (!radarFrames.length && !error)
    || loadingTileSources.includes('radar-source')
  );
  const polarLoading = polarSatelliteEnabled && (
    !polarDate
    || loadingTileSources.includes('polar-satellite-source')
  );
  const lightningLoading = lightningEnabled && (
    (forecastHour === 0 && (!mtgTimes.lightning || loadingTileSources.includes('lightning-source')))
    || (forecastHour > 0 && waitingForGlobalCape)
  );
  const satelliteLoading = satelliteEnabled && satTilesLoading;

  const layerLoadingActive =
    activeFieldLoading
    || satelliteLoading
    || observedDustLoading
    || observedFogLoading
    || radarLoading
    || polarLoading
    || lightningLoading;

  const layerLoadingLabel = (() => {
    if (!layerLoadingActive) return '';
    if (satelliteLoading) {
      return language === 'ar'
        ? `جاري تحميل صورة القمر الصناعي (${satChannelShort})…`
        : `Loading satellite imagery (${satChannelShort})…`;
    }
    if (tileRaster?.observedClouds && activeFieldLoading) {
      return language === 'ar'
        ? 'جاري تحميل طبقة الغيوم المرصودة…'
        : 'Loading observed satellite clouds…';
    }
    if (observedDustLoading) {
      return language === 'ar'
        ? 'جاري تحميل رصد الغبار بالقمر الصناعي…'
        : 'Loading satellite dust observation…';
    }
    if (observedFogLoading) {
      return language === 'ar'
        ? 'جاري تحميل رصد الضباب بالقمر الصناعي…'
        : 'Loading satellite fog observation…';
    }
    if (radarLoading) {
      return language === 'ar'
        ? 'جاري تحميل طبقة رادار الأمطار…'
        : 'Loading rain radar…';
    }
    if (polarLoading) {
      return language === 'ar'
        ? 'جاري تحميل صور الأقمار القطبية…'
        : 'Loading polar satellite imagery…';
    }
    if (lightningLoading) {
      return language === 'ar'
        ? 'جاري تحميل طبقة البروق…'
        : 'Loading lightning layer…';
    }
    return language === 'ar' ? 'جاري تحميل الطبقة…' : 'Loading the layer…';
  })();

  const noDataBannerText = (() => {
    if (layerLoadingActive) return '';
    if (satelliteEnabled && satTileFailed && field === 'none') {
      return language === 'ar'
        ? 'لا توجد بيانات لهذا الوقت — تعذر اكتمال صورة القمر الصناعي'
        : 'No data available for this time — satellite imagery could not be completed';
    }
    if (observedDustEnabled && failedTileSources.includes('observed-dust-source') && field === 'none') {
      return language === 'ar'
        ? 'لا توجد بيانات لهذا الوقت — تعذر تحميل رصد الغبار بالقمر الصناعي'
        : 'No data available for this time — satellite dust observation failed to load';
    }
    if (observedFogEnabled && failedTileSources.includes('observed-fog-source') && field === 'none') {
      return language === 'ar'
        ? 'لا توجد بيانات لهذا الوقت — تعذر تحميل رصد الضباب بالقمر الصناعي'
        : 'No data available for this time — satellite fog observation failed to load';
    }
    if (field === 'none' || waitingForGlobalManifest) return '';
    if (field === 'dust' && !hasGlobalDust) {
      return language === 'ar'
        ? 'لا توجد بيانات لهذا الوقت — توقع الغبار الصحراوي (NOAA GEFS) متاح حتى +120 ساعة فقط'
        : 'No data available for this time — mineral dust forecast (NOAA GEFS) covers up to +120 h only';
    }
    if (field === 'aerosol' && !hasGlobalAerosol) {
      return language === 'ar'
        ? 'لا توجد بيانات لهذا الوقت — توقع إجمالي الهباء الجوي (NOAA GEFS) متاح حتى +120 ساعة فقط'
        : 'No data available for this time — total aerosol forecast (NOAA GEFS) covers up to +120 h only';
    }
    if (
      shaderLoadFailed
      || failedTileSources.includes('weather-field-source')
      || failedTileSources.includes('weather-grid-source')
      || fieldPlan?.type === 'unavailable'
      || (isSingleGlobalOnlyField && !useShaderField && !tileRaster?.tileUrl)
      || (useGlobalPressure && pressureLoadFailedKey === expectedMslKey && !!expectedMslKey)
    ) {
      return language === 'ar'
        ? 'لا توجد بيانات لهذا الوقت'
        : 'No data available for this time';
    }
    return '';
  })();
  const cleanToggleLabel = overlaysHidden
    ? (language === 'ar' ? 'إظهار البطاقات' : 'Show cards')
    : (language === 'ar' ? 'إخفاء البطاقات' : 'Hide cards');
  const fullscreenToggleLabel = isFullscreen
    ? (language === 'ar' ? 'إنهاء ملء الشاشة' : 'Exit fullscreen')
    : (language === 'ar' ? 'ملء الشاشة' : 'Fullscreen');
  const statusToggleLabel = statusCollapsed
    ? (language === 'ar' ? 'إظهار تفاصيل المصدر والزمن' : 'Expand source and time')
    : (language === 'ar' ? 'طي بطاقة المصدر والزمن' : 'Collapse source and time');

  const showTimeline = field !== 'none' || radarEnabled || lightningEnabled || satLoopEligible || pressureOverlayEnabled;

  const renderFieldGroup = (group: FieldGroup, headingAr: string, headingEn: string) => (
    <div className="field-group">
      <small className="field-group-label">{language === 'ar' ? headingAr : headingEn}</small>
      <div className="field-options">
        {fieldOptions.filter((o) => o.group === group).map((option) => (
          <button
            type="button"
            key={option.key}
            className={[
              field === option.key ? 'active' : '',
              option.key === 'none' ? 'field-none-option' : ''
            ].filter(Boolean).join(' ')}
            onClick={() => {
              setField(option.key);
              if (option.key !== 'none') setSatLoopMode(false);
            }}
          >
            {option.icon}
            {language === 'ar' ? option.ar : option.en}
          </button>
        ))}
      </div>
    </div>
  );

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
              ? `خريطة الأساس: بيانات خرائط مفتوحة (OpenFreeMap) · حقول التوقع العالمية متعددة النماذج (${horizonLabelAr} · طبقات السطح والجو العلوي 850/500/250 هكتوباسكال): ECMWF IFS (0.25° · CC-BY 4.0)، NOAA GFS (0.25°)، DWD ICON-EU (~7 كم فوق المتوسط وأوروبا)، وNOAA GEFS-Aerosols · الأشعة الساعية والضباب: NOAA GFS + DWD · النماذج الإضافية وقراءات النقاط: أوبن ميتيو · الرادار والتغطية: رين فيور (مع توقع قصير المدى بالتدفق البصري) · الأقمار الثابتة (ألوان طبيعية / أشعة تحت حمراء / بخار ماء)، الغبار والضباب والبروق الحية: © يومتسات 2026 (Meteosat-12/9)، الأرصاد اليابانية (Himawari-9)، نوا/ناسا (GOES) · القمر القطبي: ناسا GIBS (VIIRS) · الأعاصير: GDACS`
              : `Base map: OpenFreeMap · Global multi-model fields (${horizonLabelEn} · surface + 850/500/250 hPa upper air): ECMWF IFS (0.25° · CC-BY 4.0), NOAA GFS (0.25°), DWD ICON-EU (~7 km Levant/Europe), NOAA GEFS-Aerosols · Hourly UV & Fog: NOAA GFS + DWD · Additional models & point readings: Open-Meteo · Radar & coverage: RainViewer (+ client-side optical-flow advection nowcast) · Geostationary satellites (GeoColour / IR / Water Vapor), live Dust, Fog & Lightning: © EUMETSAT 2026 (Meteosat-12/9), JMA (Himawari-9), NOAA/NASA (GOES) · Polar satellite: NASA GIBS (VIIRS) · Cyclones: GDACS`}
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
                <FiLayers /> {t.customBlend} ({customBlendModels.length})
              </button>
            </div>
            <small className="map-layer-note">
              {language === 'ar'
                ? `«تجميع النماذج» يحسب متوسط النماذج المتوفرة فعليًا للمنطقة والوقت المعروضين (${horizonLabelAr})`
                : `Blend averages only the models with real data for the active region and step (${horizonLabelEn})`}
            </small>
          </div>

          <div className="map-layer-section">
            <strong>{language === 'ar' ? 'حقل الطقس' : 'Weather field'}</strong>
            {renderFieldGroup('surface', 'طبقة السطح', 'Surface')}
            {renderFieldGroup('hazards', 'الظواهر والغبار', 'Hazards & air')}
            {renderFieldGroup('upper', 'طبقات الجو العليا', 'Upper air')}
          </div>

          <div className="map-layer-section">
            <strong>{language === 'ar' ? 'الرصد والأقمار الصناعية' : 'Observations and satellite'}</strong>
            <label>
              <input
                type="checkbox"
                checked={radarEnabled}
                onChange={(event) => {
                  setError('');
                  setRadarEnabled(event.target.checked);
                  if (event.target.checked) setPlaying(false);
                }}
              />
              {t.radar}
            </label>
            <label>
              <input
                type="checkbox"
                checked={satelliteEnabled}
                onChange={(event) => {
                  setError('');
                  const enabled = event.target.checked;
                  setSatelliteEnabled(enabled);
                  setPlaying(false);
                  setSatFrameIndex(null);
                  if (!enabled) setSatLoopMode(false);
                }}
              />
              {t.satellite}
            </label>
            {satelliteEnabled && (
              <div className="sat-channel-switch" role="group" aria-label={language === 'ar' ? 'قناة القمر الصناعي' : 'Satellite channel'}>
                {(
                  [
                    { key: 'geocolour', ar: 'ألوان طبيعية', en: 'Natural' },
                    { key: 'ir', ar: 'أشعة تحت حمراء', en: 'Infrared' },
                    { key: 'wv', ar: 'بخار الماء', en: 'Water vapor' }
                  ] as Array<{ key: SatChannel; ar: string; en: string }>
                ).map((ch) => (
                  <button
                    key={ch.key}
                    type="button"
                    className={satChannel === ch.key ? 'active' : ''}
                    onClick={() => {
                      setPlaying(false);
                      setSatFrameIndex(null);
                      setSatChannel(ch.key);
                    }}
                  >
                    {language === 'ar' ? ch.ar : ch.en}
                  </button>
                ))}
              </div>
            )}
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
            <label>
              <input
                type="checkbox"
                checked={observedDustEnabled}
                onChange={(event) => {
                  setError('');
                  setObservedDustEnabled(event.target.checked);
                }}
              />
              {t.dustLayer}
            </label>
            <label>
              <input
                type="checkbox"
                checked={observedFogEnabled}
                onChange={(event) => {
                  setError('');
                  setObservedFogEnabled(event.target.checked);
                }}
              />
              {t.fogSatellite}
            </label>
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
            <label>
              <input
                type="checkbox"
                checked={pressureOverlayEnabled}
                onChange={(event) => {
                  setError('');
                  setPressureOverlayEnabled(event.target.checked);
                }}
              />
              {language === 'ar' ? 'خطوط الضغط ومراكز المنخفضات (L / H)' : 'Pressure isobars & L / H centres'}
            </label>
            <label>
              <input
                type="checkbox"
                checked={windParticlesEnabled && !reducedMotion}
                disabled={reducedMotion}
                onChange={(event) => setWindParticlesEnabled(event.target.checked)}
              />
              {language === 'ar' ? 'جسيمات حركة الرياح والتيار النفاث' : 'Animated wind & jet streamlines'}
            </label>
            <small className="map-layer-note">
              {language === 'ar'
                ? 'يمكن الجمع بحرّية بين الرادار ورصد الغبار والأقمار الصناعية والبروق وأي حقل طقس.'
                : 'Radar, observed satellite dust/fog, lightning, satellite channels and weather fields can all be combined freely.'}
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
          showRadarCoverageKey={radarEnabled}
          showParticlesToggle={useGlobalWind && !reducedMotion}
          particlesActive={windParticlesEnabled && !reducedMotion}
          onToggleParticles={() => setWindParticlesEnabled((v) => !v)}
          forceCollapseTick={legendCollapseTick}
          onExpand={() => {
            if (isCompactMapViewport()) setStatusCollapsed(true);
          }}
        />
      )}

      {pendingLocation && (() => {
        const activeLayerLabel = field !== 'none' && activeFieldOption
          ? (language === 'ar' ? activeFieldOption.ar : activeFieldOption.en)
          : radarEnabled
            ? (language === 'ar' ? 'رادار الأمطار' : 'Rain radar')
            : observedDustEnabled
              ? t.dustLayer
              : observedFogEnabled
                ? t.fogSatellite
                : lightningEnabled
                  ? t.lightning
                  : satelliteEnabled
                    ? (language === 'ar' ? `القمر الصناعي (${satChannelShort})` : `Satellite (${satChannelShort})`)
                    : polarSatelliteEnabled
                      ? t.polarSatellite
                      : pressureOverlayEnabled
                        ? (language === 'ar' ? 'الضغط الجوي' : 'Pressure')
                        : (language === 'ar' ? 'خريطة الأساس' : 'Base map');
        const readingDisplay = selectedFieldReading?.text
          ?? (field !== 'none'
            ? (noDataBannerText
              ? (language === 'ar' ? 'لا توجد بيانات لهذا الوقت' : 'No data for this time')
              : (language === 'ar' ? 'جاري قراءة القيمة…' : 'Reading value…'))
            : radarEnabled
              ? (radarTimeFull || radarFrameBadge || (language === 'ar' ? 'رصد رادار' : 'Radar layer'))
              : (observedDustEnabled || observedFogEnabled || lightningEnabled || satelliteEnabled || polarSatelliteEnabled)
                ? mapTimeText
                : (language === 'ar' ? 'اختر طبقة لقراءة قيمتها' : 'Select a layer to read values'));
        return (
          <div className="map-selection-card glass-card" role="status">
            <div className="map-selection-top">
              <div className="map-selection-header">
                <strong>{language === 'ar' ? 'النقطة المحددة' : 'Selected point'}</strong>
                <span className="map-coords-readout">
                  {language === 'ar' ? (
                    <>
                      <bdi dir="ltr">{Math.abs(pendingLocation.lat).toFixed(2)}°</bdi> {pendingLocation.lat >= 0 ? 'ش' : 'ج'}
                      {' · '}
                      <bdi dir="ltr">{Math.abs(pendingLocation.lon).toFixed(2)}°</bdi> {pendingLocation.lon >= 0 ? 'ق' : 'غ'}
                    </>
                  ) : (
                    <span dir="ltr">
                      {Math.abs(pendingLocation.lat).toFixed(2)}° {pendingLocation.lat >= 0 ? 'N' : 'S'} · {Math.abs(pendingLocation.lon).toFixed(2)}° {pendingLocation.lon >= 0 ? 'E' : 'W'}
                    </span>
                  )}
                </span>
              </div>
              <div className="map-selection-reading">
                <span className="map-selection-layer-name">{activeLayerLabel}</span>
                <strong>{readingDisplay}</strong>
                {field !== 'none' && <small>{readingTimeText}</small>}
              </div>
            </div>
            <div className="map-selection-actions">
              <button type="button" className="confirm" onClick={confirmPendingLocation}>
                <FiCheck /> {language === 'ar' ? 'عرض التوقعات' : 'View forecast'}
              </button>
              <button type="button" className="cancel" onClick={() => setPendingLocation(null)}>
                <FiX /> {language === 'ar' ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          </div>
        );
      })()}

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
              <strong>{activeFieldOption && field !== 'none' ? (language === 'ar' ? activeFieldOption.ar : activeFieldOption.en) : location.name}</strong>
              <span className="collapsed-sep">·</span>
              <span className="collapsed-time">
                {radarEnabled
                  ? (radarTimeIso ? clock(radarTimeIso) : (language === 'ar' ? 'الرادار' : 'Radar'))
                  : satLoopActive || (fieldRaster?.observedClouds) || (!fieldRaster && (observedDustEnabled || observedFogEnabled || satelliteEnabled))
                    ? (clock(oldestSat ?? effectiveDustTime ?? effectiveFogTime) || forecastTimeLabel)
                    : isDiscreteFrameLaggingNow && fieldRaster?.validTime
                      ? `${language === 'ar' ? 'إطار' : 'Frame'} ${clock(fieldRaster.validTime)}`
                      : `${forecastTimeLabel} ${clock(fieldRaster?.validTime ?? nowFlooredHourIso)}`}
              </span>
              <em className="collapsed-tz">{tzLabel}</em>
            </div>
          ) : (
            <>
              <div>
                <span>{language === 'ar' ? 'المصدر' : 'Source'}</span>
                <strong>{mapSourceLabel}</strong>
                {runText && <small className="map-source-run">{runText}</small>}
                {alsoDrawnText && <small className="map-source-notice map-source-also">{alsoDrawnText}</small>}
                {sourceNoticeText && <small className="map-source-notice">{sourceNoticeText}</small>}
                {layerLoadingActive && (
                  <small className="map-source-notice map-field-loading"><span className="mini-loader" />{layerLoadingLabel}</small>
                )}
              </div>
              <div>
                <span>{language === 'ar' ? 'الزمن' : 'Time'}</span>
                <strong>{mapTimeText}</strong>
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
            onClick={() => setStatusCollapsed((value) => {
              const next = !value;
              if (!next && isCompactMapViewport()) setLegendCollapseTick((n) => n + 1);
              return next;
            })}
          >
            {statusCollapsed ? <FiChevronDown /> : <FiChevronUp />}
          </button>
        </div>
      )}

      {showTimeline && (
        <div className="map-timeline glass-card">
          {radarEnabled && radarFrames.length > 0 ? (
            <>
              <button type="button" onClick={() => setPlaying((value) => !value)} aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? <FiPause /> : <FiPlay />}
              </button>
              <button
                type="button"
                className="timeline-speed-btn"
                onClick={() => setPlaySpeed((s) => (s === 1 ? 2 : 1))}
                aria-label={language === 'ar' ? 'سرعة الحركة' : 'Playback speed'}
              >
                {playSpeed}×
              </button>
              <input
                type="range"
                dir="ltr"
                min="0"
                max={Math.max(0, radarFrames.length - 1)}
                value={Math.min(radarFrameIndex, Math.max(0, radarFrames.length - 1))}
                onChange={(event) => {
                  setPlaying(false);
                  setRadarFrameIndex(Number(event.target.value));
                }}
                aria-label={language === 'ar' ? 'شريط وقت الرادار' : 'Radar timeline'}
              />
              <strong className={activeRadarFrame?.kind === 'nowcast' ? 'timeline-nowcast-pill' : 'timeline-step-pill'}>
                {radarTime}
              </strong>
              <small>{radarFrameBadge}</small>
            </>
          ) : satLoopActive ? (
            <>
              <button type="button" onClick={() => setPlaying((value) => !value)} aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? <FiPause /> : <FiPlay />}
              </button>
              <input
                type="range"
                dir="ltr"
                min="0"
                max={Math.max(0, satHistory.length - 1)}
                value={safeSatFrameIndex}
                onChange={(event) => {
                  setPlaying(false);
                  const idx = Number(event.target.value);
                  setSatFrameIndex(idx >= satHistory.length - 1 ? null : idx);
                }}
                aria-label={language === 'ar' ? `حركة القمر الصناعي (${satLoopSpanLabel})` : `Satellite loop (${satLoopSpanLabel})`}
              />
              <strong className="timeline-step-pill">{oldestSat ? `${clock(oldestSat)} GMT+3` : '—'}</strong>
              <small>{language === 'ar' ? `حركة القمر (${satChannelShort} · ${satLoopSpanLabel})` : `Satellite loop (${satChannelShort} · ${satLoopSpanLabel})`}</small>
              {field !== 'none' && (
                <button type="button" className="timeline-mode-btn" onClick={() => { setPlaying(false); setSatLoopMode(false); }}>
                  {language === 'ar' ? 'شريط التوقع' : 'Forecast'}
                </button>
              )}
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
              <div className="timeline-slider-group" dir="ltr">
                <button
                  type="button"
                  className="timeline-step-nav"
                  aria-label={language === 'ar' ? 'الخطوة السابقة' : 'Previous step'}
                  onClick={() => {
                    setPlaying(false);
                    setForecastHourIndex((i) => Math.max(0, i - 1));
                  }}
                >
                  <FiChevronLeft />
                </button>
                <input
                  type="range"
                  dir="ltr"
                  className="timeline-forecast-slider"
                  min="0"
                  max={Math.max(0, futureHours.length - 1)}
                  value={activeStepIndex}
                  onChange={(event) => {
                    setPlaying(false);
                    setForecastHourIndex(Number(event.target.value));
                  }}
                  aria-label={language === 'ar' ? `شريط زمن التوقع (${horizonLabelAr})` : `Forecast timeline (${horizonLabelEn})`}
                />
                <button
                  type="button"
                  className="timeline-step-nav"
                  aria-label={language === 'ar' ? 'الخطوة التالية' : 'Next step'}
                  onClick={() => {
                    setPlaying(false);
                    setForecastHourIndex((i) => Math.min(futureHours.length - 1, i + 1));
                  }}
                >
                  <FiChevronRight />
                </button>
              </div>
              <strong className="timeline-step-pill">{timelineStepPillLabel}</strong>
              <button
                type="button"
                className="timeline-speed-btn"
                onClick={() => setPlaySpeed((s) => (s === 1 ? 2 : 1))}
                aria-label={language === 'ar' ? 'سرعة التشغيل' : 'Playback speed'}
              >
                {playSpeed}×
              </button>
              <div className="forecast-quick-jumps">
                {quickJumpTargets.map((item) => (
                  <button
                    type="button"
                    key={item.hour}
                    className={activeStepIndex === item.index ? 'active' : ''}
                    onClick={() => { setPlaying(false); setForecastHourIndex(item.index); }}
                  >
                    {formatStepBadge(item.hour)}
                  </button>
                ))}
              </div>
              {satLoopEligible && (
                <button type="button" className="timeline-mode-btn" onClick={() => { setPlaying(false); setSatLoopMode(true); }}>
                  {language === 'ar' ? 'حركة القمر' : 'Sat loop'}
                </button>
              )}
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
      {layerLoadingActive && !loading && (
        <div className="map-layer-loading-pill glass-card" role="status" aria-live="polite">
          <span className="mini-loader" />
          <span>{layerLoadingLabel}</span>
        </div>
      )}
      {noDataBannerText && (
        <div className="map-no-data-banner glass-card" role="status" aria-live="polite">
          <FiInfo />
          <span>{noDataBannerText}</span>
        </div>
      )}
      {error && <div className="map-error">{error}</div>}
    </div>
  );
}
