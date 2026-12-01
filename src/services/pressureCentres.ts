/**
 * Finds surface low (L) and high (H) pressure centres over the Middle East region
 * from Open-Meteo's free forecast API (multi-point request, model: best match).
 * One request covers every forecast step and is cached for 30 minutes.
 */
export interface PressureCentre {
  kind: 'low' | 'high';
  lat: number;
  lon: number;
  hPa: number;
}

import { gridIndexForHour, loadRegionalGrid } from './regionalGrid';

export async function fetchPressureCentres(forecastHour: number, signal?: AbortSignal): Promise<PressureCentre[]> {
  const grid = await loadRegionalGrid(signal);
  if (signal?.aborted) return [];
  const { lats, lons } = grid;
  const field = grid.values.pressure_msl[gridIndexForHour(grid, forecastHour)];
  if (!field) return [];
  const centres: PressureCentre[] = [];
  const radius = 2;
  for (let i = 1; i < lats.length - 1; i += 1) {
    for (let j = 1; j < lons.length - 1; j += 1) {
      const value = field[i][j];
      if (!Number.isFinite(value)) continue;
      let isMin = true;
      let isMax = true;
      let sum = 0;
      let count = 0;
      for (let di = -radius; di <= radius; di += 1) {
        for (let dj = -radius; dj <= radius; dj += 1) {
          if (!di && !dj) continue;
          const neighbour = field[i + di]?.[j + dj];
          if (!Number.isFinite(neighbour)) continue;
          if (neighbour <= value) isMin = false;
          if (neighbour >= value) isMax = false;
          sum += neighbour;
          count += 1;
        }
      }
      if (!count) continue;
      const contrast = Math.abs(sum / count - value);
      if (isMin && contrast >= 1.5) centres.push({ kind: 'low', lat: lats[i], lon: lons[j], hPa: Math.round(value) });
      if (isMax && contrast >= 1.5) centres.push({ kind: 'high', lat: lats[i], lon: lons[j], hPa: Math.round(value) });
    }
  }
  return centres;
}
