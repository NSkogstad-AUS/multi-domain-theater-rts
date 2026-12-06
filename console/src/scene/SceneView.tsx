import { useEffect, useRef } from "react";
import type { TerrainData, ViewOptions, World } from "../simulation/types";
import { TheaterRenderer } from "./TheaterRenderer";

type Props = {
  terrain: TerrainData;
  world: World;
  selected: string | null;
  selectedPlace: number | null;
  options: ViewOptions;
  onSelect: (id: string | null) => void;
  onActivate: (id: string) => void;
  onFollowChange: (following: boolean) => void;
  onPlaceSelect: (index: number) => void;
  onPlaceActivate: (index: number) => void;
  onReady: (renderer: TheaterRenderer | null) => void;
  onStats: (fps: number) => void;
  onError: (message: string) => void;
};
export function SceneView(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const renderer = useRef<TheaterRenderer | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  useEffect(() => {
    try {
      const instance = new TheaterRenderer(
        host.current!,
        props.terrain,
        (id) => callbacks.current.onSelect(id),
        (fps) => callbacks.current.onStats(fps),
        (message) => callbacks.current.onError(message),
        (id) => callbacks.current.onActivate(id),
        (following) => callbacks.current.onFollowChange(following),
        (index) => callbacks.current.onPlaceSelect(index),
        (index) => callbacks.current.onPlaceActivate(index),
      );
      renderer.current = instance;
      instance.setWorld(callbacks.current.world);
      instance.setOptions(callbacks.current.options);
      instance.setSelected(callbacks.current.selected);
      instance.setSelectedPlace(callbacks.current.selectedPlace);
      callbacks.current.onReady(instance);
      return () => {
        callbacks.current.onReady(null);
        instance.dispose();
        renderer.current = null;
      };
    } catch (e) {
      callbacks.current.onError(
        `3D view could not start: ${e instanceof Error ? e.message : String(e)}. A browser with WebGL 2 is required.`,
      );
    }
  }, [props.terrain]);
  useEffect(() => renderer.current?.setWorld(props.world), [props.world]);
  useEffect(
    () => renderer.current?.setSelected(props.selected),
    [props.selected],
  );
  useEffect(
    () => renderer.current?.setSelectedPlace(props.selectedPlace),
    [props.selectedPlace],
  );
  useEffect(() => renderer.current?.setOptions(props.options), [props.options]);
  return <div className="three-viewport" ref={host} />;
}
