/**
 * Dedicated Web Worker for off-main-thread satellite mosaic (GeoColour / IR / Water Vapor)
 * & smooth MTG Dust/Fog RGB tile compositing, with LRU tile cache for instant loop replay.
 */
import {
  renderMtgDustTile,
  renderMtgFogTile,
  renderPolarMosaicTile,
  renderSatelliteTile,
  setGibsFallbacks,
} from "./globalSatellite";

type WorkerRequest =
  | { type: "fallbacks"; fallbacks: Record<string, string[]>; available?: Record<string, string[]> }
  | { type: "abort"; id: number }
  | { type: "tile"; id: number; kind: "satmosaic" | "mtgdust" | "mtgfog" | "polarmosaic"; url: string };

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerGlobalLike;
const controllers = new Map<number, AbortController>();
const MAX_CACHE = 180;
const tileCache = new Map<string, Uint8Array>();

function getCached(key: string): ArrayBuffer | null {
  const hit = tileCache.get(key);
  if (!hit) return null;
  tileCache.delete(key);
  tileCache.set(key, hit);
  return hit.slice().buffer;
}

function putCached(key: string, data: ArrayBuffer): void {
  tileCache.set(key, new Uint8Array(data.slice(0)));
  if (tileCache.size > MAX_CACHE) {
    const oldest = tileCache.keys().next().value as string | undefined;
    if (oldest) tileCache.delete(oldest);
  }
}

workerScope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === "fallbacks") {
    setGibsFallbacks(msg.fallbacks, msg.available);
    return;
  }
  if (msg.type === "abort") {
    const ctrl = controllers.get(msg.id);
    if (ctrl) {
      ctrl.abort();
      controllers.delete(msg.id);
    }
    return;
  }
  if (msg.type === "tile") {
    const cacheKey = `${msg.kind}:${msg.url}`;
    const hit = getCached(cacheKey);
    if (hit) {
      workerScope.postMessage({ type: "result", id: msg.id, data: hit }, [hit]);
      return;
    }
    const ctrl = new AbortController();
    controllers.set(msg.id, ctrl);
    try {
      const data =
        msg.kind === "mtgdust"
          ? await renderMtgDustTile(msg.url, ctrl.signal)
          : msg.kind === "mtgfog"
            ? await renderMtgFogTile(msg.url, ctrl.signal)
            : msg.kind === "polarmosaic"
              ? await renderPolarMosaicTile(msg.url, ctrl.signal)
              : await renderSatelliteTile(msg.url, ctrl.signal, (layer, time) => {
                  workerScope.postMessage({ type: "incomplete", layer, time });
                });
      if (ctrl.signal.aborted) return;
      if (data.byteLength > 120) putCached(cacheKey, data);
      workerScope.postMessage({ type: "result", id: msg.id, data }, [data]);
    } catch (error) {
      const err = error as Error | undefined;
      workerScope.postMessage({
        type: "error",
        id: msg.id,
        aborted: ctrl.signal.aborted || err?.name === "AbortError",
        message: err?.message ?? "WORKER_TILE_FAILED",
      });
    } finally {
      controllers.delete(msg.id);
    }
  }
};
