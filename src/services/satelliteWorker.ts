/**
 * Dedicated Web Worker for off-main-thread satellite mosaic & smooth MTG dust tile compositing.
 * Keeps MapLibre GL UI & 3D globe rotation locked at 60 FPS while zooming into live 10-min imagery.
 */
import {
  renderMtgDustTile,
  renderSatelliteTile,
  setGibsFallbacks,
} from "./globalSatellite";

type WorkerRequest =
  | { type: "fallbacks"; fallbacks: Record<string, string[]> }
  | { type: "abort"; id: number }
  | { type: "tile"; id: number; kind: "satmosaic" | "mtgdust"; url: string };

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerGlobalLike;
const controllers = new Map<number, AbortController>();

workerScope.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === "fallbacks") {
    setGibsFallbacks(msg.fallbacks);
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
    const ctrl = new AbortController();
    controllers.set(msg.id, ctrl);
    try {
      const data =
        msg.kind === "mtgdust"
          ? await renderMtgDustTile(msg.url, ctrl.signal)
          : await renderSatelliteTile(msg.url, ctrl.signal, (layer, time) => {
              workerScope.postMessage({ type: "incomplete", layer, time });
            });
      if (ctrl.signal.aborted) return;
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
