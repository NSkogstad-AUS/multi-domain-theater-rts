import { useEffect, useRef } from "react";
import type { TerrainData, ViewOptions, World } from "../simulation/types";
import { TheaterRenderer } from "./TheaterRenderer";
import type { GridCell } from "./WeatherGrid";
import type { ThreatCatalogue } from "./MilSymbol";
import type { RadarPreview } from "../simulation/RadarVisuals";
import type { Theme } from "../ui/theme";

type Props = {
  theme: Theme;
  terrain: TerrainData;
  world: World;
  selected: string | null;
  selectedPlace: number | null;
  selectedCell: string | null;
  threatCatalogue: ThreatCatalogue | null;
  radarPreview: RadarPreview | null;
  options: ViewOptions;
  onSelect: (id: string | null) => void;
  onActivate: (id: string) => void;
  onFollowChange: (following: boolean) => void;
  onPlaceSelect: (index: number) => void;
  onPlaceActivate: (index: number) => void;
  onCellSelect: (cell: GridCell) => void;
  onCloudStatus: (status: string) => void;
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
        (cell) => callbacks.current.onCellSelect(cell),
        (status) => callbacks.current.onCloudStatus(status),
      );
      renderer.current = instance;
      instance.setTheme(callbacks.current.theme);
      instance.setWorld(callbacks.current.world);
      instance.setOptions(callbacks.current.options);
      instance.setSelected(callbacks.current.selected);
      instance.setSelectedPlace(callbacks.current.selectedPlace);
      instance.setSelectedCell(callbacks.current.selectedCell);
      instance.setThreatCatalogue(callbacks.current.threatCatalogue);
      instance.setRadarPreview(callbacks.current.radarPreview);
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
  useEffect(() => renderer.current?.setTheme(props.theme), [props.theme]);
  useEffect(
    () => renderer.current?.setSelected(props.selected),
    [props.selected],
  );
  useEffect(
    () => renderer.current?.setSelectedPlace(props.selectedPlace),
    [props.selectedPlace],
  );
  useEffect(
    () => renderer.current?.setSelectedCell(props.selectedCell),
    [props.selectedCell],
  );
  useEffect(
    () => renderer.current?.setThreatCatalogue(props.threatCatalogue),
    [props.threatCatalogue],
  );
  useEffect(() => renderer.current?.setOptions(props.options), [props.options]);
  useEffect(
    () => renderer.current?.setRadarPreview(props.radarPreview),
    [props.radarPreview],
  );
  return <div className="three-viewport" ref={host} />;
}
