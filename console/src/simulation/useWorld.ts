import { useCallback, useEffect, useRef, useState } from "react";
import type { TerrainData, TerrainPyramid, World } from "./types";

export function useWorld() {
  const [world, setWorld] = useState<World | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const ws = useRef<WebSocket | null>(null);
  useEffect(() => {
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      const endpoint =
        new URLSearchParams(location.search).get("ws") ?? "ws://127.0.0.1:8765";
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
          if (packet.type === "world") setWorld(packet);
          if (packet.type === "error") setError(packet.message);
          if (packet.type === "telemetry")
            setError(
              "The legacy survey gateway is running. Start bridge/theater_server.py for the multi-domain world.",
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
    const timer = setInterval(() => setNow(Date.now()), 250);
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
  const stale = world ? now / 1000 - world.sensor_time > 2 : true;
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
            { signal: controller.signal },
          );
          if (!response.ok)
            throw new Error(
              `Detailed terrain could not be loaded (${response.status}).`,
            );
          detail = await response.json();
          if (
            !detail ||
            detail.version !== 1 ||
            !Number.isInteger(detail.segments) ||
            detail.segments < 8 ||
            detail.segments > 256 ||
            !Number.isInteger(detail.maxLevel) ||
            detail.maxLevel < 0 ||
            detail.maxLevel > 8 ||
            detail.widthMeters !== metadata.widthMeters ||
            detail.heightMeters !== metadata.heightMeters ||
            detail.revision !== metadata.detailRevision ||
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
