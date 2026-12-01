import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FiActivity,
  FiCheck,
  FiCloud,
  FiCrosshair,
  FiDroplet,
  FiGlobe,
  FiInfo,
  FiLayers,
  FiMap,
  FiMapPin,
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
import { cachedGridExpiry, cachedGridRunTime, capeStops, cloudStops, gridIndexForHour, loadRegionalGrid, renderGridImage } from '../services/regionalGrid';
import { latestMtgTime, observedCloudImage } from '../services/mtgImagery';
import {
  latestSatelliteTimes,
  oldestSatelliteTime,
  registerSatelliteProtocol,
  satelliteListText,
  satellitesInBox,
  type SatKey,
  type SatTimes
} from '../services/globalSatellite';
import { fetchPressureCentres } from '../services/pressureCentres';
import {
  aerosolRaster,
  lightningRaster,
  fieldSourceLabel,
  radarLegend,
  satelliteRaster,
  weatherRasterForField
} from '../services/weatherTileService';
import type { LegendBand, MapLegend } from '../services/weatherTileService';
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
      <span>{bands[0]?.label}</span>
      <span>{bands[Math.floor((bands.length - 1) / 2)]?.label}</span>
      <span>{bands[bands.length - 1]?.label}</span>
    </div>
  </div>
);

const LegendBandList = ({ bands }: { bands: LegendBand[] }) => (
  <div className="map-legend-band-list" dir="ltr">
    {bands.map((band, index) => (
      <span className="map-legend-band-item" key={`${band.label}-detail-${index}`}>
        <i aria-hidden="true" style={{ backgroundColor: band.color }} />
        <b>{band.label}</b>
      </span>
    ))}
  </div>
);

const MapLegendCard = ({
  language,
  legend,
  note,
  title
}: {
  language: Language;
  legend: MapLegend;
  note?: string;
  title: string;
}) => {
  const bands = legend.bands ?? [];
  const secondaryBands = legend.secondaryBands ?? [];
  const primaryLabel = language === 'ar' ? legend.primaryLabelAr : legend.primaryLabelEn;
  const secondaryLabel = language === 'ar' ? legend.secondaryLabelAr : legend.secondaryLabelEn;
  const unit = language === 'ar' ? legend.unitAr : legend.unitEn;
  const legendNote = language === 'ar' ? legend.noteAr : legend.noteEn;

  return (
    <section className="map-color-legend glass-card" aria-label={title}>
      <div className="map-color-legend-heading">
        <strong>{title}</strong>
        {unit && <span>{unit}</span>}
      </div>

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

      {legendNote && <small>{legendNote}</small>}
      {note && note !== legendNote && <small>{note}</small>}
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
  const mapRef = useRef<MapLibreMap | null>(null);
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
  const [aerosolEnabled, setAerosolEnabled] = useState(false);
  const [cyclonesEnabled, setCyclonesEnabled] = useState(false);
  const [lightningEnabled, setLightningEnabled] = useState(false);
  const [layersOpen, setLayersOpen] = useState(() => !isCompactMapViewport());
  const [mapReady, setMapReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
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
  // Bumped when the cached forecast grid expires while the map stays open.
  const [gridTick, setGridTick] = useState(0);
  const [gridRunTime, setGridRunTime] = useState<string | undefined>(undefined);
  const selectedCoordinates = pendingLocation ?? location;
  const forecastHour = futureHours[forecastHourIndex];
  const fieldRaster = useMemo(
    () => field === 'none' ? null : weatherRasterForField(field, forecastHour, mtgTimes.dust),
    [field, forecastHour, mtgTimes.dust]
  );
  const currentAerosolRaster = useMemo(
    () => aerosolRaster(mtgTimes.dust),
    [mtgTimes.dust]
  );
  const needsGeo = satelliteEnabled || (field === 'clouds' && forecastHour === 0);
  const needsDust = aerosolEnabled || field === 'dust';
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
              'icon-allow-overlap': true,
              'text-field': ['get', 'reading'],
              // OpenFreeMap only serves Noto Sans glyphs; the MapLibre default font 404s.
              'text-font': ['Noto Sans Regular'],
              'text-offset': [0, -3.35],
              'text-size': 13,
              'text-allow-overlap': true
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
              'icon-allow-overlap': true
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
              'text-allow-overlap': true,
              'text-font': ['Noto Sans Bold']
            },
            paint: {
              'text-color': ['match', ['get', 'kind'], 'low', '#ff3b3b', '#2f7bff'],
              'text-halo-color': '#ffffff',
              'text-halo-width': 2
            }
          });

          map.on('click', (event) => {
            if (gestureMovedRef.current) return;
            const nextLocation: Coordinates = {
              lat: event.lngLat.lat,
              lon: event.lngLat.lng,
              name: languageRef.current === 'ar' ? 'موقع من الخريطة' : 'Map location',
              source: 'coordinates'
            };
            setPendingLocation(nextLocation);
            setLayersOpen(false);
            setCreditsOpen(false);
            const source = map?.getSource('selected-location') as GeoJSONSource | undefined;
            source?.setData({
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [nextLocation.lon, nextLocation.lat] },
              properties: { reading: '' }
            });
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
      map?.remove();
      mapRef.current = null;
    };
    // The map instance is created once. Reactive data is updated in focused effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'weather-field-source';
    const layerId = 'weather-field-layer';
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
    if (!fieldRaster) return;
    if (fieldRaster.observedClouds) {
      if (!mtgTimes.geo) return;
      let cancelled = false;
      observedCloudImage(mtgTimes.geo)
        .then((image) => {
          const m = mapRef.current;
          if (cancelled || !m || m.getSource(sourceId)) return;
          m.addSource(sourceId, { type: 'image', url: image.url, coordinates: image.coordinates });
          m.addLayer({
            id: layerId,
            type: 'raster',
            source: sourceId,
            paint: { 'raster-opacity': fieldRaster.opacity, 'raster-fade-duration': 0 }
          }, firstBaseLabelLayer(m));
        })
        .catch(() => setError(language === 'ar' ? 'تعذر تحميل صورة الغيوم من القمر الصناعي الآن' : 'Satellite cloud image unavailable right now'));
      return () => { cancelled = true; };
    }
    if (!fieldRaster.tileUrl && !fieldRaster.gridVariable) return;
    if (fieldRaster.gridVariable) {
      const variable = fieldRaster.gridVariable;
      let cancelled = false;
      loadRegionalGrid()
        .then((grid) => {
          const m = mapRef.current;
          if (cancelled || !m || m.getSource(sourceId)) return;
          setGridRunTime(grid.runTime);
          const image = renderGridImage(grid, variable, gridIndexForHour(grid, forecastHour), variable === 'cape' ? capeStops : cloudStops);
          if (!image) return;
          m.addSource(sourceId, { type: 'image', url: image.url, coordinates: image.coordinates });
          m.addLayer({
            id: layerId,
            type: 'raster',
            source: sourceId,
            paint: { 'raster-opacity': fieldRaster.opacity, 'raster-fade-duration': 0 }
          }, firstBaseLabelLayer(m));
        })
        .catch(() => setError(language === 'ar' ? 'تعذر تحميل طبقة الغيوم الآن' : 'Cloud layer unavailable right now'));
      return () => { cancelled = true; };
    }
    map.addSource(sourceId, {
      type: 'raster',
      tiles: [fieldRaster.tileUrl],
      tileSize: fieldRaster.tileSize,
      maxzoom: fieldRaster.maxZoom,
      bounds: webMercatorBounds,
      attribution: fieldRaster.attribution
    });
    map.addLayer({
      id: layerId,
      type: 'raster',
      source: sourceId,
      paint: {
        // Rain is transparent where it is dry, so it keeps full strength over the satellite;
        // full-cover fields are thinned so the clouds below still show.
        'raster-opacity': satelliteEnabled && field !== 'precipitation'
          ? Math.min(fieldRaster.opacity, 0.56)
          : fieldRaster.opacity,
        'raster-fade-duration': 0,
        'raster-resampling': 'linear'
      }
    }, firstBaseLabelLayer(map));
  }, [field, fieldRaster, forecastHour, gridTick, language, mapReady, mtgTimes.geo, satelliteEnabled]);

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

  // Forecast grid (clouds +6…+72, thunderstorm potential, L/H centres): reload when its
  // 60-minute cache expires while the map is open and the tab is visible.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const expiry = cachedGridExpiry();
      if (expiry && expiry < Date.now() && document.visibilityState === 'visible') {
        setGridTick((value) => value + 1);
      }
    }, 300000);
    return () => window.clearInterval(timer);
  }, []);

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
        // Dust map = live satellite image, so the dust reading is for now too.
        field === 'dust' ? 0 : forecastHour,
        controller.signal,
        fieldRaster?.timeKind === 'instant' ? fieldRaster.validTime : undefined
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
    pendingLocation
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
    } else {
      map.setMaxBounds(WORLD_BOUNDS);
      fitWorldZoom(map);
    }
  }, [mapReady, projection]);

  // Satellites inside the view, for the source card.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !satelliteEnabled) return;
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
  }, [mapReady, projection, satelliteEnabled]);

  // Newest frame of every geostationary satellite, checked every 2 minutes while shown.
  useEffect(() => {
    if (!satelliteEnabled) return;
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
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [mtgTimes.geo, satelliteEnabled]);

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
    const configureRaster = (
      enabled: boolean,
      sourceId: string,
      layerId: string,
      raster: ReturnType<typeof satelliteRaster>,
      belowField = false
    ) => {
      const opacity = belowField && fieldRaster ? Math.min(raster.opacity, 0.6) : raster.opacity;
      const existing = map.getSource(sourceId) as RasterTileSource | undefined;
      // Same layer, newer image (a satellite published a new frame): swap the tiles in place so
      // the old picture stays on screen until the new tiles arrive, instead of blanking the map.
      if (enabled && raster.tileUrl && existing && map.getLayer(layerId) && typeof existing.setTiles === 'function') {
        const current = (existing as unknown as { tiles?: string[] }).tiles?.[0];
        if (current !== raster.tileUrl) existing.setTiles([raster.tileUrl]);
        map.setPaintProperty(layerId, 'raster-opacity', opacity);
        const beforeId = belowField && map.getLayer('weather-field-layer') ? 'weather-field-layer' : firstBaseLabelLayer(map);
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
        paint: {
          // Under a weather field the satellite steps back so the field stays readable.
          'raster-opacity': opacity,
          'raster-fade-duration': 0,
          'raster-resampling': 'linear'
        }
      }, belowField && map.getLayer('weather-field-layer')
        ? 'weather-field-layer'
        : firstBaseLabelLayer(map));
    };

    configureRaster(
      satelliteEnabled,
      'satellite-source',
      'satellite-layer',
      satelliteRaster(satTimes),
      true
    );
    configureRaster(
      aerosolEnabled,
      'aerosol-source',
      'aerosol-layer',
      currentAerosolRaster
    );
  }, [aerosolEnabled, currentAerosolRaster, fieldRaster, mapReady, satTimes, satelliteEnabled]);

  // Lightning and thunderstorms: observed flashes (EUMETSAT MTG-LI) for "Now",
  // thunderstorm potential (Open-Meteo CAPE grid) for forecast steps.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const sourceId = 'lightning-source';
    const layerId = 'lightning-layer';
    if (map.getLayer(layerId)) map.removeLayer(layerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);
    if (!lightningEnabled) return;
    if (forecastHour === 0) {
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
    let cancelled = false;
    loadRegionalGrid()
      .then((grid) => {
        const m = mapRef.current;
        if (cancelled || !m || m.getSource(sourceId)) return;
        setGridRunTime(grid.runTime);
        const image = renderGridImage(grid, 'cape', gridIndexForHour(grid, forecastHour), capeStops);
        if (!image) return;
        m.addSource(sourceId, { type: 'image', url: image.url, coordinates: image.coordinates });
        m.addLayer({
          id: layerId,
          type: 'raster',
          source: sourceId,
          paint: { 'raster-opacity': 0.85, 'raster-fade-duration': 0 }
        }, firstBaseLabelLayer(m));
      })
      .catch(() => setError(language === 'ar' ? 'تعذر تحميل احتمال العواصف الرعدية الآن' : 'Thunderstorm potential unavailable right now'));
    return () => { cancelled = true; };
  }, [forecastHour, gridTick, language, lightningEnabled, mapReady, mtgTimes.lightning]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const showCentres = field === 'pressure';
    map.setLayoutProperty('pressure-centres-label', 'visibility', showCentres ? 'visible' : 'none');
    if (!showCentres) return;
    const controller = new AbortController();
    fetchPressureCentres(forecastHour, controller.signal)
      .then((centres) => {
        const source = mapRef.current?.getSource('pressure-centres') as GeoJSONSource | undefined;
        source?.setData({
          type: 'FeatureCollection',
          features: centres.map((centre) => ({
            type: 'Feature' as const,
            geometry: { type: 'Point' as const, coordinates: [centre.lon, centre.lat] },
            properties: {
              kind: centre.kind,
              label: `${centre.kind === 'low' ? (language === 'ar' ? 'منخفض L' : 'L') : (language === 'ar' ? 'مرتفع H' : 'H')}\n${centre.hPa}`
            }
          }))
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [field, forecastHour, gridTick, language, mapReady]);

  // A new field, step or overlay starts clean; old tile errors must not linger.
  useEffect(() => { setError(''); }, [field, forecastHour, satelliteEnabled, lightningEnabled]);

  // Surface tile failures instead of silently showing an empty/stale map.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const onError = (event: { sourceId?: string; error?: { name?: string; message?: string } }) => {
      const aborted = event.error?.name === 'AbortError' || /abort/i.test(event.error?.message ?? '');
      if (!aborted && event.sourceId && /weather-field|satellite|aerosol|radar|lightning/.test(event.sourceId)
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

  useEffect(() => {
    if (!playing) return;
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
  }, [playing, radarEnabled, radarFrames.length]);

  // Latin digits, like the legend numbers and readings.
  const locale = language === 'ar' ? 'ar-JO-u-nu-latn' : 'en-GB';
  const clock = (iso?: string) => iso
    ? new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
    : '';
  const shownSats = viewSats.filter((key) => satTimes[key]);
  const oldestSat = oldestSatelliteTime(shownSats, satTimes);
  const baseSourceLabel = radarEnabled
    ? (language === 'ar' ? 'رادار الأمطار · رين فيور' : 'Rain radar · RainViewer')
    : aerosolEnabled
      ? fieldSourceLabel(currentAerosolRaster, language)
      : fieldRaster
        ? fieldSourceLabel(fieldRaster, language)
        : lightningEnabled
          ? (forecastHour === 0
            ? fieldSourceLabel(lightningRaster(), language)
            : (language === 'ar' ? 'توقع احتمال العواصف الرعدية (CAPE) · نموذج ECMWF الأوروبي (أوبن ميتيو)' : 'Thunderstorm-potential forecast (CAPE) · ECMWF model (Open-Meteo)'))
        : satelliteEnabled
          ? (shownSats.length
            ? `${language === 'ar' ? 'أقمار صناعية' : 'Satellites'}: ${satelliteListText(shownSats, satTimes, language)}`
            : fieldSourceLabel(satelliteRaster(), language))
          : language === 'ar'
            ? 'خريطة الأساس'
            : 'Base map';
  // A field drawn over the satellite picture: name the satellites underneath too.
  const satUnderField = satelliteEnabled && (radarEnabled || aerosolEnabled || !!fieldRaster || lightningEnabled) && oldestSat;
  const mapSourceLabel = satUnderField
    ? `${baseSourceLabel} · ${language === 'ar' ? `تحتها صور أقمار صناعية (أقدم صورة ${clock(oldestSat)})` : `over satellite images (oldest ${clock(oldestSat)})`}`
    : baseSourceLabel;
  const activeFieldOption = fieldOptions.find((option) => option.key === field);
  const activeMapLegend = radarEnabled
    ? radarLegend
    : aerosolEnabled
      ? currentAerosolRaster.legend
      : lightningEnabled
        ? lightningRaster().legend
        : fieldRaster?.legend;
  const activeLegendTitle = radarEnabled
    ? (language === 'ar' ? 'رادار الأمطار' : 'Rain radar')
    : aerosolEnabled
      ? (language === 'ar' ? 'الغبار والهباء الجوي' : 'Dust and aerosol')
      : lightningEnabled
        ? t.lightning
      : activeFieldOption
        ? (language === 'ar' ? activeFieldOption.ar : activeFieldOption.en)
        : '';
  const activeLegendBaseNote = radarEnabled || aerosolEnabled
    ? undefined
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
  // Grid layers (clouds +6…, CAPE) draw the whole UTC hour of now + step.
  const gridHourIso = new Date(Math.floor((Date.now() + forecastHour * 3600000) / 3600000) * 3600000).toISOString();
  const satelliteImageText = (iso?: string) => iso
    ? (language === 'ar' ? `صورة القمر: ${clock(iso)}` : `Satellite image: ${clock(iso)}`)
    : (language === 'ar' ? 'جاري جلب آخر صورة…' : 'Loading the latest image…');
  const satelliteTimeText = oldestSat
    ? (shownSats.length > 1
      ? (language === 'ar' ? `أقدم صورة ظاهرة: ${clock(oldestSat)}` : `Oldest image shown: ${clock(oldestSat)}`)
      : satelliteImageText(oldestSat))
    : satelliteImageText(undefined);
  const forecastTimeLabel = forecastHour === 0 ? (language === 'ar' ? 'الآن' : 'Now') : `+${forecastHour}h`;
  // Exact rain window in local time, e.g. «من الخميس 04:00 لـ 10:00».
  const rainWindowText = fieldRaster?.timeKind === 'window6h' && fieldRaster.windowStart && fieldRaster.validTime
    ? (language === 'ar'
      ? `مجموع المطر من ${dayClock(fieldRaster.windowStart)} لـ ${clock(fieldRaster.validTime)}`
      : `Rain total from ${dayClock(fieldRaster.windowStart)} to ${clock(fieldRaster.validTime)}`)
    : '';
  // DWD's daily UV covers only today + 2 days: later steps show the last covered day.
  const uvClamped = fieldRaster?.timeKind === 'daily' && !!fieldRaster.validTime
    && fieldRaster.validTime.slice(0, 10) < new Date(Date.now() + forecastHour * 3600000).toISOString().slice(0, 10);
  /** The time the map actually shows, in local time, worded for a normal reader. */
  const mapTimeText = radarEnabled
    ? (radarTime
      ? (language === 'ar' ? `رصد الرادار: ${radarTime}` : `Radar scan: ${radarTime}`)
      : (language === 'ar' ? 'جاري تحميل إطارات الرادار…' : 'Loading radar frames…'))
    : aerosolEnabled
      ? satelliteImageText(mtgTimes.dust)
      : fieldRaster
        ? fieldRaster.observedClouds
          ? `${language === 'ar' ? 'رصد حقيقي' : 'Observed'} · ${satelliteImageText(mtgTimes.geo)}`
          : field === 'dust'
            ? `${language === 'ar' ? 'رصد حقيقي' : 'Observed'} · ${satelliteImageText(mtgTimes.dust)}`
            : fieldRaster.timeKind === 'window6h'
              ? `${forecastTimeLabel} · ${rainWindowText}`
              : fieldRaster.timeKind === 'daily'
                ? (language === 'ar'
                  ? `${forecastTimeLabel} · أعلى قيمة يوم ${dayName(fieldRaster.validTime)}${uvClamped ? ' (آخر يوم متوفر من المصدر)' : ''}`
                  : `${forecastTimeLabel} · ${dayName(fieldRaster.validTime)} daily maximum${uvClamped ? ' (last day the source covers)' : ''}`)
                : `${forecastTimeLabel} · ${language === 'ar' ? 'توقع ليوم ' : 'forecast for '}${dayClock(fieldRaster.gridVariable ? gridHourIso : fieldRaster.validTime)}`
        : lightningEnabled
          ? (forecastHour === 0
            ? (mtgTimes.lightning
              ? (language === 'ar' ? `بروق مرصودة لغاية ${clock(mtgTimes.lightning)}` : `Lightning observed up to ${clock(mtgTimes.lightning)}`)
              : satelliteImageText(undefined))
            : `${forecastTimeLabel} · ${language === 'ar' ? 'توقع ليوم ' : 'forecast for '}${dayClock(gridHourIso)}`)
          : satelliteEnabled
            ? satelliteTimeText
            : `${forecastTimeLabel} · ${dayClock(new Date().toISOString())}`;
  // Model run behind the forecast that is drawn (shown under the legend).
  const runIso = lightningEnabled
    ? (forecastHour > 0 ? (gridRunTime ?? cachedGridRunTime()) : undefined)
    : fieldRaster?.gridVariable
    ? (gridRunTime ?? cachedGridRunTime())
    : fieldRaster?.timeKind === 'instant' || fieldRaster?.timeKind === 'window6h'
      ? fieldRaster.runTime
      : undefined;
  const runText = runIso && !radarEnabled && !aerosolEnabled
    ? (language === 'ar' ? `تشغيل النموذج: ${dayClock(runIso)}` : `Model run: ${dayClock(runIso)}`)
    : '';
  const readingTimeText = fieldRaster?.timeKind === 'window6h'
    ? rainWindowText
    : fieldRaster?.observedClouds
      ? (language === 'ar' ? 'توقع النموذج لهاي الساعة (الخريطة = رصد القمر)' : 'Model value for this hour (map = satellite observation)')
      : field === 'dust'
        ? (language === 'ar' ? 'تقدير كمية الغبار من نموذج CAMS (الخريطة = رصد القمر)' : 'CAMS model dust estimate (map = satellite observation)')
        : forecastTimeLabel;
  const activeLegendNote = [
    activeLegendBaseNote,
    !lightningEnabled && fieldRaster?.timeKind === 'window6h' ? rainWindowText : '',
    runText
  ].filter(Boolean).join(' · ') || undefined;

  const changeProjection = (mode: ProjectionMode) => {
    setProjection(mode);
    setPendingLocation(null);
    if (isCompactMapViewport()) setLayersOpen(false);
    mapRef.current?.flyTo({
      center: [location.lon, location.lat],
      zoom: mode === 'globe' ? 1.35 : 5,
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

  const cancelPendingLocation = () => {
    setPendingLocation(null);
  };

  return (
    <div className="weather-map-shell">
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
        <button type="button" className="layers-toggle" aria-label={t.layers} onClick={() => setLayersOpen((value) => !value)}>
          <FiLayers /> <span className="compact-label">{t.layers}</span>
        </button>
        <button
          type="button"
          className="map-live-button"
          aria-label={locating ? t.locating : t.liveLocation}
          aria-busy={locating}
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
          onClick={() => {
            setPendingLocation(null);
            mapRef.current?.flyTo({ center: [location.lon, location.lat], zoom: 7 });
          }}
        >
          <FiMapPin /> <span className="compact-label">{location.name}</span>
        </button>
        <button
          type="button"
          className="map-credits-toggle"
          aria-label={creditsOpen ? t.hideMapCredits : t.mapCredits}
          aria-expanded={creditsOpen}
          onClick={() => setCreditsOpen((value) => !value)}
        >
          <FiInfo /> <span className="compact-label">{t.mapCredits}</span>
        </button>
      </div>

      {creditsOpen && (
        <div className="map-credits-popover glass-card">
          <strong>{t.mapCredits}</strong>
          <p>
            {language === 'ar'
              ? 'خريطة الأساس: بيانات خرائط مفتوحة · حقول الطقس: الأرصاد الألمانية (ICON/AICON) · توقع الغيوم واحتمال العواصف ومراكز الضغط: نموذج ECMWF عبر أوبن ميتيو · قراءات المواقع: أوبن ميتيو · الرادار: رين فيور · القمر الصناعي والغيوم المرصودة والغبار والبروق: © يومتسات 2026 (Meteosat-12) · الأعاصير: نظام الإنذار العالمي'
              : 'Base map: open map data · Weather fields: DWD (ICON/AICON) · Cloud forecast, thunderstorm potential and pressure centres: ECMWF via Open-Meteo · Point readings: Open-Meteo · Radar: RainViewer · Satellite, observed clouds, dust and lightning: © EUMETSAT 2026 (Meteosat-12) · Cyclones: GDACS'}
          </p>
        </div>
      )}

      {layersOpen && (
        <aside className="map-layers-panel glass-card">
          <div className="map-layer-section">
            <strong>{language === 'ar' ? 'مصدر توقعات الموقع المحدد' : 'Selected-location forecast source'}</strong>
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
                ? 'هذه الأزرار تغيّر توقعات الموقع المختار فقط؛ طبقات الخريطة من الأرصاد الألمانية وأوبن ميتيو ويومتسات'
                : 'These buttons change the selected-location forecast only; map layers come from DWD, Open-Meteo and EUMETSAT'}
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

      {activeMapLegend && activeLegendTitle && !pendingLocation && (
        <MapLegendCard
          language={language}
          legend={activeMapLegend}
          note={activeLegendNote}
          title={activeLegendTitle}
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

      {!pendingLocation && (
        <div className="map-status glass-card">
          <div><span>{language === 'ar' ? 'المصدر' : 'Source'}</span><strong>{mapSourceLabel}</strong></div>
          <div>
            <span>{language === 'ar' ? 'الزمن' : 'Time'}</span>
            <strong>
              {mapTimeText}
            </strong>
          </div>
          <div><span>{language === 'ar' ? 'الموقع المختار' : 'Selected location'}</span><strong>{location.name}</strong></div>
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
                  className={forecastHourIndex === index ? 'active' : ''}
                  onClick={() => setForecastHourIndex(index)}
                >
                  {hour === 0 ? (language === 'ar' ? 'الآن' : 'Now') : `+${hour}`}
                </button>
              ))}
            </div>
            <small>{language === 'ar' ? 'توقع زمني من مصدر طبقة الخريطة' : 'Timeline from the map-layer source'}</small>
          </>
        )}
      </div>
      )}

      <div className="map-instruction"><FiMapPin /> {t.selectOnMap}</div>
      {error && <div className="map-error">{error}</div>}
    </div>
  );
}
