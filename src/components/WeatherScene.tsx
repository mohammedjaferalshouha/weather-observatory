import { type CSSProperties, useEffect, useRef } from 'react';
import { WeatherAtmosphere, WeatherTheme } from '../types';

interface Props {
  theme: WeatherTheme;
  atmosphere: WeatherAtmosphere;
  reducedMotion: boolean;
}

interface StarParticle {
  x: number;
  y: number;
  size: number;
  opacity: number;
  duration: number;
  delay: number;
  tint: string;
}

interface RainParticle {
  x: number;
  length: number;
  width: number;
  opacity: number;
  duration: number;
  delay: number;
}

interface SnowParticle {
  x: number;
  size: number;
  opacity: number;
  duration: number;
  delay: number;
  sway: number;
}

interface DustParticle {
  y: number;
  size: number;
  opacity: number;
  duration: number;
  delay: number;
  rise: number;
}

interface WindStreak {
  y: number;
  width: number;
  opacity: number;
  duration: number;
  delay: number;
  arc: number;
}

interface FrostCrystal {
  x: number;
  y: number;
  size: number;
  opacity: number;
  duration: number;
  delay: number;
}

interface HailPellet {
  x: number;
  size: number;
  opacity: number;
  duration: number;
  delay: number;
}

const seeded = (index: number, salt: number): number => {
  const raw = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
  return raw - Math.floor(raw);
};

const STAR_TINTS = ['#ffffff', '#e6f0ff', '#dceaff', '#fff5e2', '#eef6ff'];

const STARS: StarParticle[] = Array.from({ length: 52 }, (_, i) => {
  const bright = i % 9 === 0;
  const yBias = Math.pow(seeded(i, 2), 1.32);
  return {
    x: Number((2 + seeded(i, 1) * 96).toFixed(2)),
    y: Number((2 + yBias * 54).toFixed(2)),
    size: Number((bright ? 1.9 + seeded(i, 3) * 0.7 : 1 + seeded(i, 3) * 0.85).toFixed(2)),
    opacity: Number((bright ? 0.72 + seeded(i, 4) * 0.24 : 0.32 + seeded(i, 4) * 0.44).toFixed(2)),
    duration: Number((2.8 + seeded(i, 5) * 3.8).toFixed(2)),
    delay: Number((-seeded(i, 6) * 5.2).toFixed(2)),
    tint: STAR_TINTS[i % STAR_TINTS.length]
  };
});

const RAIN_DROPS: RainParticle[] = Array.from({ length: 44 }, (_, i) => {
  const near = i % 3 === 0;
  return {
    x: Number((-6 + seeded(i, 11) * 112).toFixed(2)),
    length: Math.round(near ? 48 + seeded(i, 12) * 26 : 26 + seeded(i, 12) * 18),
    width: near ? 1.5 : 1,
    opacity: Number((near ? 0.42 + seeded(i, 13) * 0.28 : 0.18 + seeded(i, 13) * 0.18).toFixed(2)),
    duration: Number((near ? 0.56 + seeded(i, 14) * 0.22 : 0.86 + seeded(i, 14) * 0.34).toFixed(2)),
    delay: Number((-seeded(i, 15) * 1.6).toFixed(2))
  };
});

const SNOW_FLAKES: SnowParticle[] = Array.from({ length: 36 }, (_, i) => {
  const near = i % 3 === 0;
  return {
    x: Number((-4 + seeded(i, 21) * 108).toFixed(2)),
    size: Number((near ? 4.4 + seeded(i, 22) * 2.6 : 2.2 + seeded(i, 22) * 1.8).toFixed(2)),
    opacity: Number((near ? 0.64 + seeded(i, 23) * 0.26 : 0.32 + seeded(i, 23) * 0.24).toFixed(2)),
    duration: Number((near ? 7.8 + seeded(i, 24) * 3.6 : 11.8 + seeded(i, 24) * 5.2).toFixed(2)),
    delay: Number((-seeded(i, 25) * 14).toFixed(2)),
    sway: Math.round((seeded(i, 26) - 0.5) * 54)
  };
});

const DUST_MOTES: DustParticle[] = Array.from({ length: 38 }, (_, i) => ({
  y: Number((6 + seeded(i, 32) * 84).toFixed(2)),
  size: Number((1.6 + seeded(i, 33) * 2.8).toFixed(2)),
  opacity: Number((0.18 + seeded(i, 34) * 0.3).toFixed(2)),
  duration: Number((6.2 + seeded(i, 35) * 7.8).toFixed(2)),
  delay: Number((-seeded(i, 36) * 12).toFixed(2)),
  rise: Math.round((seeded(i, 37) - 0.5) * 26)
}));

const WIND_STREAKS: WindStreak[] = Array.from({ length: 12 }, (_, i) => ({
  y: Number((8 + seeded(i, 41) * 72).toFixed(2)),
  width: Math.round(145 + seeded(i, 42) * 155),
  opacity: Number((0.12 + seeded(i, 43) * 0.16).toFixed(2)),
  duration: Number((2.3 + seeded(i, 44) * 2.1).toFixed(2)),
  delay: Number((-seeded(i, 45) * 4.2).toFixed(2)),
  arc: Math.round((seeded(i, 46) - 0.5) * 18)
}));

const FROST_CRYSTALS: FrostCrystal[] = Array.from({ length: 18 }, (_, i) => ({
  x: Number((3 + seeded(i, 51) * 94).toFixed(2)),
  y: Number((6 + seeded(i, 52) * 84).toFixed(2)),
  size: Number((2 + seeded(i, 53) * 2.2).toFixed(2)),
  opacity: Number((0.24 + seeded(i, 54) * 0.32).toFixed(2)),
  duration: Number((4.8 + seeded(i, 55) * 5.2).toFixed(2)),
  delay: Number((-seeded(i, 56) * 8).toFixed(2))
}));

const HAIL_PELLETS: HailPellet[] = Array.from({ length: 18 }, (_, i) => ({
  x: Number((-4 + seeded(i, 61) * 108).toFixed(2)),
  size: Number((3 + seeded(i, 62) * 2.2).toFixed(2)),
  opacity: Number((0.55 + seeded(i, 63) * 0.32).toFixed(2)),
  duration: Number((0.44 + seeded(i, 64) * 0.22).toFixed(2)),
  delay: Number((-seeded(i, 65) * 1.2).toFixed(2))
}));

export default function WeatherScene({ theme, atmosphere, reducedMotion }: Props) {
  const {
    period,
    condition,
    thermal,
    windLevel,
    dustLevel,
    frost,
    hail,
    cloudCover,
    windSpeed,
    windGusts,
    temperature,
    heavy
  } = atmosphere;
  const sceneRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let rafId = 0;
    const syncScrollFade = () => {
      rafId = 0;
      const el = sceneRef.current;
      if (!el) return;
      const fade = Math.max(0, Math.min(1, 1 - window.scrollY / 340));
      el.style.setProperty('--celestial-scroll', fade.toFixed(3));
    };
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(syncScrollFade);
    };
    syncScrollFade();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const showStars =
    (period === 'night' && (condition === 'clear' || condition === 'partly-cloudy')) ||
    ((period === 'dawn' || period === 'dusk') && condition === 'clear');

  const starCount =
    period === 'night'
      ? condition === 'clear'
        ? STARS.length
        : Math.max(16, Math.round(STARS.length * (1 - cloudCover / 135)))
      : 16;

  const starLayerOpacity =
    period === 'night'
      ? condition === 'clear'
        ? 0.94
        : Math.max(0.28, Number((0.72 - cloudCover / 180).toFixed(2)))
      : 0.26;

  const showOrb =
    condition === 'clear' ||
    condition === 'partly-cloudy' ||
    condition === 'cloudy' ||
    condition === 'dust';

  const showCloudCanopy =
    condition === 'cloudy' ||
    condition === 'rain' ||
    condition === 'storm' ||
    condition === 'snow' ||
    condition === 'fog';

  const cloudBankCount =
    condition === 'clear'
      ? cloudCover >= 15
        ? 1
        : 0
      : condition === 'partly-cloudy'
        ? 3
        : condition === 'fog' || condition === 'dust'
          ? 2
          : 4;

  const effectiveWind = Math.max(windSpeed, windGusts * 0.68);
  const cloudSpeedFactor = Number(
    Math.max(0.36, Math.min(1, 1 - Math.max(0, effectiveWind - 10) * 0.011)).toFixed(2)
  );
  const dustSpeedFactor = Number(
    Math.max(0.42, Math.min(1.05, 1 - Math.max(0, effectiveWind - 12) * 0.01)).toFixed(2)
  );

  const showRain = condition === 'rain' || condition === 'storm';
  const rainCount = heavy || condition === 'storm' ? RAIN_DROPS.length : 28;
  const rainAngle = Math.min(20, Math.max(5, Math.round(5 + effectiveWind * 0.28)));
  const rainShiftVh = Number((Math.tan((rainAngle * Math.PI) / 180) * 115).toFixed(1));

  const showSnow = condition === 'snow';
  const snowCount = heavy ? SNOW_FLAKES.length : 26;
  const snowDriftPx = Math.min(110, Math.max(18, Math.round(18 + effectiveWind * 1.45)));

  const showMist = condition === 'fog';
  const showDust = condition === 'dust' || dustLevel !== 'none';
  const dustMoteCount =
    dustLevel === 'heavy' ? DUST_MOTES.length : dustLevel === 'moderate' ? 26 : 16;

  const showWindStreaks = windLevel === 'windy' || windLevel === 'gale';
  const windStreakCount = windLevel === 'gale' ? WIND_STREAKS.length : 8;
  const windSpeedFactor = windLevel === 'gale' ? 0.72 : 1;

  const showFrost = frost;
  const showFrostCrystals = frost && temperature <= -2 && condition !== 'snow';
  const showHeatShimmer =
    (thermal === 'hot' || thermal === 'warm') &&
    (period === 'day' || period === 'dusk') &&
    (condition === 'clear' || condition === 'partly-cloudy');

  const showLightning = condition === 'storm';
  const showHail = hail && condition === 'storm';

  const sceneVars = {
    '--rain-angle': `${rainAngle}deg`,
    '--rain-shift': `${rainShiftVh}vh`,
    '--snow-drift': `${snowDriftPx}px`,
    '--cloud-speed': cloudSpeedFactor,
    '--dust-speed': dustSpeedFactor,
    '--wind-speed-factor': windSpeedFactor,
    '--star-layer-opacity': starLayerOpacity
  } as CSSProperties;

  return (
    <div
      ref={sceneRef}
      className={`weather-scene scene-${theme} scene-period-${period} scene-cond-${condition} scene-thermal-${thermal} scene-wind-${windLevel}${dustLevel !== 'none' ? ` scene-dust-${dustLevel}` : ''}${frost ? ' scene-frost' : ''}${heavy ? ' scene-heavy' : ''}${reducedMotion ? ' scene-still' : ''}`}
      style={sceneVars}
      aria-hidden="true"
    >
      <div className="scene-sky-sheen" />

      {showStars && (
        <div className="star-layer">
          {STARS.slice(0, starCount).map((star, index) => (
            <i
              key={index}
              style={{
                left: `${star.x}%`,
                top: `${star.y}%`,
                width: `${star.size}px`,
                height: `${star.size}px`,
                backgroundColor: star.tint,
                '--star-opacity': star.opacity,
                '--dur': `${star.duration}s`,
                '--delay': `${star.delay}s`
              } as CSSProperties}
            />
          ))}
        </div>
      )}

      <div className="scene-celestial">
        <div className="scene-orb-halo" />
        {showOrb && <div className="scene-orb" />}
      </div>

      {showHeatShimmer && <div className="heat-layer" />}

      {showCloudCanopy && <div className="scene-cloud-canopy" />}

      {cloudBankCount > 0 && (
        <div className="scene-clouds">
          {cloudBankCount >= 1 && <div className="scene-cloud cloud-one" />}
          {cloudBankCount >= 2 && <div className="scene-cloud cloud-two" />}
          {cloudBankCount >= 3 && <div className="scene-cloud cloud-three" />}
          {cloudBankCount >= 4 && <div className="scene-cloud cloud-four" />}
        </div>
      )}

      {showMist && (
        <div className="mist-layer">
          <div className="scene-mist mist-one" />
          <div className="scene-mist mist-two" />
          <div className="scene-mist mist-three" />
        </div>
      )}

      {showDust && (
        <div className="dust-layer">
          <div className="scene-dust-haze" />
          <div className="scene-dust-band dust-band-one" />
          <div className="scene-dust-band dust-band-two" />
          {DUST_MOTES.slice(0, dustMoteCount).map((mote, index) => (
            <i
              key={index}
              style={{
                top: `${mote.y}%`,
                width: `${mote.size}px`,
                height: `${mote.size}px`,
                '--mote-opacity': mote.opacity,
                '--dur': `${mote.duration}s`,
                '--delay': `${mote.delay}s`,
                '--rise': `${mote.rise}px`
              } as CSSProperties}
            />
          ))}
        </div>
      )}

      {showWindStreaks && (
        <div className="wind-layer">
          {WIND_STREAKS.slice(0, windStreakCount).map((streak, index) => (
            <i
              key={index}
              style={{
                top: `${streak.y}%`,
                width: `${streak.width}px`,
                '--streak-opacity': streak.opacity,
                '--dur': `${streak.duration}s`,
                '--delay': `${streak.delay}s`,
                '--arc': `${streak.arc}px`
              } as CSSProperties}
            />
          ))}
        </div>
      )}

      {showRain && (
        <div className="rain-layer">
          {RAIN_DROPS.slice(0, rainCount).map((drop, index) => (
            <i
              key={index}
              style={{
                left: `${drop.x}%`,
                width: `${drop.width}px`,
                height: `${drop.length}px`,
                '--drop-opacity': drop.opacity,
                '--dur': `${drop.duration}s`,
                '--delay': `${drop.delay}s`
              } as CSSProperties}
            />
          ))}
        </div>
      )}

      {showHail && (
        <div className="hail-layer">
          {HAIL_PELLETS.map((pellet, index) => (
            <i
              key={index}
              style={{
                left: `${pellet.x}%`,
                width: `${pellet.size}px`,
                height: `${pellet.size}px`,
                '--pellet-opacity': pellet.opacity,
                '--dur': `${pellet.duration}s`,
                '--delay': `${pellet.delay}s`
              } as CSSProperties}
            />
          ))}
        </div>
      )}

      {showSnow && (
        <div className="snow-layer">
          {SNOW_FLAKES.slice(0, snowCount).map((flake, index) => (
            <i
              key={index}
              style={{
                left: `${flake.x}%`,
                width: `${flake.size}px`,
                height: `${flake.size}px`,
                '--flake-opacity': flake.opacity,
                '--dur': `${flake.duration}s`,
                '--delay': `${flake.delay}s`,
                '--sway': `${flake.sway}px`
              } as CSSProperties}
            />
          ))}
        </div>
      )}

      {showFrost && (
        <div className="frost-layer">
          <div className="scene-frost-rim" />
          {showFrostCrystals &&
            FROST_CRYSTALS.map((crystal, index) => (
              <i
                key={index}
                style={{
                  left: `${crystal.x}%`,
                  top: `${crystal.y}%`,
                  width: `${crystal.size}px`,
                  height: `${crystal.size}px`,
                  '--crystal-opacity': crystal.opacity,
                  '--dur': `${crystal.duration}s`,
                  '--delay': `${crystal.delay}s`
                } as CSSProperties}
              />
            ))}
        </div>
      )}

      {showLightning && (
        <div className="lightning-layer">
          <div className="lightning lightning-a" />
          <div className="lightning lightning-b" />
        </div>
      )}

      <div className="scene-horizon" />
      <div className="scene-depth" />
    </div>
  );
}
