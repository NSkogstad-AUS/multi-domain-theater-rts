import { useCallback, useEffect, useRef, useState } from "react";
import type { TerrainData, TerrainPyramid, World, WorldMotion } from "./types";
import { applyMotion, worldStateKey } from "./types";

export function useWorld() {
  const [world, setWorld] = useState<World | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(true);
  const sensorTime = useRef(-Infinity);
  const latestState = useRef("");
  const latestWorld = useRef<World | null>(null);
  const ws = useRef<WebSocket | null>(null);
  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      const override = new URLSearchParams(location.search).get("ws");
      const endpoint = new URL(override ?? "ws://127.0.0.1:8765");
      if (!override) endpoint.searchParams.set("compact", "1");
      let socket: WebSocket;
      try {
        socket = new WebSocket(endpoint);
      } catch {
        setError("Invalid WebSocket address. Remove the ws query parameter.");
        return;
      }
      ws.current = socket;
      socket.onopen = () => {
        setConnected(true);
        setError("");
      };
      socket.onmessage = (e) => {
        try {
          const packet = JSON.parse(e.data);
          if (packet.type === "heartbeat") {
            sensorTime.current = packet.sensor_time;
            setStale(Date.now() / 1000 - sensorTime.current > 2);
          }
          if (packet.type === "world") {
            sensorTime.current = packet.sensor_time;
            setStale(Date.now() / 1000 - sensorTime.current > 2);
            const state = worldStateKey(packet);
            if (state !== latestState.current) {
              latestState.current = state;
              latestWorld.current = packet;
              setWorld(packet);
            }
          }
          if (packet.type === "motion" && latestWorld.current) {
            sensorTime.current = packet.sensor_time;
            setStale(Date.now() / 1000 - sensorTime.current > 2);
            const next = applyMotion(
              latestWorld.current,
              packet as WorldMotion,
            );
            if (next) {
              latestState.current = worldStateKey(next);
              latestWorld.current = next;
              setWorld(next);
            }
          }
          if (packet.type === "error") setError(packet.message);
          if (packet.type === "telemetry")
            setError(
              "The legacy survey gateway is running. Start the Rust theater server for the multi-domain world.",
            );
        } catch {
          setError("The gateway sent an unreadable message.");
        }
      };
      socket.onerror = () => socket.close();
      socket.onclose = () => {
        setConnected(false);
        if (!stopped) retry = setTimeout(connect, 1200);
      };
    };
    connect();
    const timer = setInterval(
      () => setStale(Date.now() / 1000 - sensorTime.current > 2),
      250,
    );
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(timer);
      ws.current?.close();
    };
  }, []);
  const command = useCallback(
    (action: string, fields: Record<string, unknown> = {}) => {
      setError("");
      if (ws.current?.readyState !== WebSocket.OPEN) {
        setError("Gateway disconnected. It will reconnect automatically.");
        return;
      }
      ws.current.send(JSON.stringify({ action, ...fields }));
    },
    [],
  );
  return { world, connected, stale, error, setError, command };
}

export function useTerrain(metadata: World["terrain"] | undefined) {
  const [terrain, setTerrain] = useState<TerrainData | null>(null);
  const [error, setError] = useState("");
  const path = metadata
    ? `${metadata.heightfield}?revision=${metadata.revision}`
    : undefined;
  useEffect(() => {
    if (!metadata || !path) return;
    const controller = new AbortController();
    setTerrain(null);
    setError("");
    fetch(path, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            `Terrain pack could not be loaded (${response.status}).`,
          );
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength !== metadata.width * metadata.height * 4)
          throw new Error("Terrain heightfield has an invalid length.");
        const elevations = new Float32Array(buffer);
        if (controller.signal.aborted) return;
        let detail: TerrainPyramid | undefined;
        if (metadata.detailManifest) {
          const response = await fetch(
            `${metadata.detailManifest}?revision=${metadata.detailRevision}`,
            // Revalidate: the tile format can change without a new revision.
            { signal: controller.signal, cache: "no-cache" },
          );
          if (!response.ok)
            throw new Error(
              `Detailed terrain could not be loaded (${response.status}).`,
            );
          detail = await response.json();
          if (
            !detail ||
            detail.version !== 2 ||
            !(detail.heightStep > 0 && detail.heightStep <= 10) ||
            !Number.isInteger(detail.segments) ||
            detail.segments < 8 ||
            detail.segments > 256 ||
            !Number.isInteger(detail.maxLevel) ||
            detail.maxLevel < 0 ||
            detail.maxLevel > 8 ||
            detail.widthMeters !== metadata.widthMeters ||
            detail.heightMeters !== metadata.heightMeters ||
            detail.revision !== metadata.detailRevision ||
            detail.zeroIsNoData !== metadata.zeroIsNoData ||
            JSON.stringify(detail.contourLevels) !==
              JSON.stringify(metadata.contourLevels) ||
            !detail.tileRoot.startsWith(`/terrains/${metadata.id}/detail/`)
          )
            throw new Error("Detailed terrain manifest is invalid.");
        }
        if (controller.signal.aborted) return;
        setTerrain({ metadata, elevations, detail });
      })
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      });
    return () => controller.abort();
  }, [path]);
  return { terrain, error };
}
