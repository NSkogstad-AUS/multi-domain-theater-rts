import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Box,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Compass,
  Crosshair,
  Download,
  Eye,
  FileUp,
  Grid2X2,
  Layers,
  Mountain,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Route,
  Search,
  Target,
  X,
  Plane,
  Anchor,
  Shield,
  Radar,
  Users,
  RotateCw,
  Wind,
  Waves,
  Cloud,
  Droplets,
  Thermometer,
  SquareDashedMousePointer,
  Ruler,
  Sun,
  Moon,
} from "lucide-react";
import { WEATHER_LAYERS } from "../scene/WeatherLayer";
import type { WeatherLayerId } from "../simulation/types";

const WEATHER_BUTTONS: [WeatherLayerId, typeof Wind][] = [
  ["wind", Wind],
  ["current", Droplets],
  ["waves", Waves],
  ["cloud", Cloud],
  ["sst", Thermometer],
];
import { SceneView } from "../scene/SceneView";
import { TheaterRenderer, RELIEF } from "../scene/TheaterRenderer";
import { orderChoices, type Choice } from "../simulation/orders";
import { OrderMenu } from "./OrderMenu";
import {
  DOMAINS,
  DOMAIN_NAMES,
  formatTime,
  TEAM_COLORS,
  visibleTo,
} from "../simulation/types";
import type { Domain, Scenario, ViewOptions } from "../simulation/types";
import { useTerrain, useWorld } from "../simulation/useWorld";
import {
  useRegionalPlaces,
  useThreatCatalogue,
} from "../simulation/useRegionalPlaces";
import { mergeRegionalPlaces } from "../simulation/RegionalPlaces";
import { DomainIcon, UnitIcon } from "./DomainIcon";
import { AssetInspector } from "./AssetInspector";
import { PlaceInspector } from "./PlaceInspector";
import { RadarModelCatalogue } from "./RadarModelCatalogue";
import { radarPreviewFor } from "../simulation/RadarVisuals";
import {
  matchesReference,
  radarModelGroups,
  radarModelSummary,
} from "../simulation/RadarReferences";
import { threat } from "../scene/MilSymbol";
import { sampleTerrain } from "../simulation/types";
import { affiliation } from "../simulation/RegionalPlaces";
import { CellInspector } from "./CellInspector";
import type { GridCell } from "../scene/WeatherGrid";
import { AddAsset } from "./AddAsset";
import { MapCompass } from "./MapCompass";
import { MapTools, type MapTool } from "./MapTools";
import { GroupInspector, TaskGroups } from "./GroupInspector";
import { useTheme } from "./useTheme";
import { formationRoutes, groupsOf } from "../simulation/groups";
import {
  adjacentAsset,
  DEFAULT_VIEW,
  isTextEntry,
  readViewOptions,
  revealAsset,
  saveViewOptions,
  shortcutFor,
} from "./interactions";

export function App() {
  const { theme, toggleTheme } = useTheme();
  const { world, connected, stale, error, setError, command } = useWorld();
  const { terrain, error: terrainError } = useTerrain(world?.terrain);
  const { places: regionalPlaces, error: placesError } = useRegionalPlaces(
    world?.terrain.id,
  );
  const threatCatalogue = useThreatCatalogue(world?.terrain.id);
  // Keep the display catalogue out of protocol snapshots and exported scenarios.
  // Reference points are static for a run; telemetry updates do not rebuild this index.
  const places = useMemo(
    () => mergeRegionalPlaces(world?.scenario.labels ?? [], regionalPlaces),
    [world?.run_id, world?.scenario.id, regionalPlaces],
  );
  const displayWorld = useMemo(
    () =>
      world
        ? { ...world, scenario: { ...world.scenario, labels: places } }
        : null,
    [world, places],
  );
  const [selected, setSelected] = useState<string | null>(null),
    [query, setQuery] = useState("");
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null),
    [tool, setTool] = useState<MapTool | null>(null);
  const [selectedPlace, setSelectedPlace] = useState<number | null>(null);
  const [radarModelId, setRadarModelId] = useState<string | null>(null);
  const [radarPreviewShown, setRadarPreviewShown] = useState(true);
  /** Replay position while the scrubber is held; sent as a seek on release. */
  const [scrub, setScrub] = useState<number | null>(null);
  const [pickedCell, setCell] = useState<GridCell | null>(null);
  const [cloudStatus, setCloudStatus] = useState(
    "Loading satellite cloud observations…",
  );
  const place = selectedPlace === null ? null : (places[selectedPlace] ?? null);
  const radarPreview = radarPreviewFor(place, radarModelId);
  const [filter, setFilter] = useState<Domain | "all">("all");
  const [options, setOptions] = useState<ViewOptions>(() => readViewOptions());
  const [layersOpen, setLayersOpen] = useState(false),
    [libraryOpen, setLibraryOpen] = useState(false),
    [adding, setAdding] = useState(false),
    [helpOpen, setHelpOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [rosterTab, setRosterTab] = useState<"assets" | "places">("assets");
  const [searchRequested, setSearchRequested] = useState(false);
  const [following, setFollowing] = useState(false),
    [eventsOpen, setEventsOpen] = useState(false),
    [sceneError, setSceneError] = useState("");
  const renderer = useRef<TheaterRenderer | null>(null),
    file = useRef<HTMLInputElement>(null),
    searchInput = useRef<HTMLInputElement>(null);
  const lastInspector = useRef<React.ReactNode>(null);
  const shortcutHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  const asset = world?.assets.find((a) => a.id === selected) ?? null;
  const groups = useMemo(() => groupsOf(world?.assets ?? []), [world]);
  const groupMembers = (selectedGroup && groups.get(selectedGroup)) || [];
  // Re-read each render so the inspector follows the sim clock.
  const cell =
    pickedCell && (renderer.current?.gridCell(pickedCell.key) ?? pickedCell);
  const enabled = connected && !stale && !!world && !world.replay;
  const onReady = useCallback((instance: TheaterRenderer | null) => {
    renderer.current = instance;
  }, []);
  const onSelect = (id: string | null) => {
    setSelectedGroup(null);
    setSelectedPlace(null);
    setCell(null);
    setSelected(id);
    setAdding(false);
    renderer.current?.setSelected(id, true);
    setFollowing(renderer.current?.isFollowing() ?? false);
    const target = world?.assets.find((a) => a.id === id);
    if (target)
      setOptions((o) => ({
        ...o,
        domains: { ...o.domains, [target.domain]: true },
      }));
  };
  const focusAsset = (id: string) => {
    const target = world?.assets.find((a) => a.id === id);
    if (!target) return;
    onSelect(id);
    setOptions((o) => revealAsset(o, target.domain));
    renderer.current?.focus(id);
    setFollowing(renderer.current?.isFollowing() ?? false);
    renderer.current?.focusMap();
  };
  const selectPlace = (index: number) => {
    onSelect(null);
    if (index !== selectedPlace) {
      setRadarModelId(places[index]?.radar?.models[0]?.id ?? null);
      setRadarPreviewShown(true);
    }
    setSelectedPlace(index);
  };
  const focusPlace = (index: number) => {
    const point = places[index];
    if (!point) return;
    selectPlace(index);
    renderer.current?.focusPlace(point.position);
    renderer.current?.focusMap();
  };
  const selectCell = (next: GridCell) => {
    onSelect(null);
    setCell(next);
  };
  const clearSelection = () => {
    setSelectedGroup(null);
    setSelectedPlace(null);
    setCell(null);
    setSelected(null);
    renderer.current?.setSelected(null, true);
    setFollowing(false);
  };
  const selectGroup = (name: string) => {
    clearSelection();
    setAdding(false);
    setSelectedGroup(name);
  };
  const focus = () => {
    if (groupMembers.length) {
      const n = groupMembers.length;
      renderer.current?.focusPlace([
        groupMembers.reduce((s, m) => s + m.position[0], 0) / n,
        groupMembers.reduce((s, m) => s + m.position[1], 0) / n,
        0,
      ]);
      renderer.current?.focusMap();
    } else if (selectedPlace !== null) focusPlace(selectedPlace);
    else if (asset) focusAsset(asset.id);
    else if (cell) {
      renderer.current?.focusPlace(cell.center);
      renderer.current?.focusMap();
    }
  };
  const toggleFollow = () => {
    if (!asset && !place) return;
    if (renderer.current?.isFollowing()) renderer.current.setFollow(false);
    else focus();
  };
  const centerTheater = () => {
    renderer.current?.centerTheater();
    renderer.current?.focusMap();
  };
  const startAdding = () => {
    clearSelection();
    setLibraryOpen(false);
    setAdding(true);
  };
  const openSearch = () => {
    setLibraryOpen(false);
    setRosterOpen(true);
    setRosterTab("assets");
    setFilter("all");
    setSearchRequested(true);
  };
  const toggle = (
    key:
      | "labels"
      | "placeLabels"
      | "grid"
      | "contours"
      | "routes"
      | "bathymetry"
      | "coverage"
      | "structures"
      | "aerodromes"
      | "ports"
      | "militarySites"
      | "threats"
      | "friendlyRadarRings"
      | "radarSweep",
  ) => setOptions((o) => ({ ...o, [key]: !o[key] }));
  // Right-click orders for the selected asset; the closure sees this render.
  // Open map moves at once; places, bases and assets open a choice menu.
  const [orderMenu, setOrderMenu] = useState<{
    x: number;
    y: number;
    title: string;
    choices: Choice[];
  } | null>(null);
  const runChoice = (c: Choice) => {
    for (const [action, fields] of c.orders) command(action, fields);
    setOrderMenu(null);
  };
  useEffect(() => setOrderMenu(null), [selected]);
  useEffect(() => {
    renderer.current?.setOrderHandler(
      groupMembers.length && enabled && !tool
        ? (t) => {
            // A group moves in formation to a map point or a place.
            const to =
              t.kind === "point"
                ? [t.east, t.north]
                : t.kind === "place"
                  ? places[t.index]?.position
                  : null;
            if (!to) return;
            for (const { id, points } of formationRoutes(groupMembers, [
              [to[0], to[1]],
            ]))
              command("route", { id, points, loop: false });
          }
        : asset && world && enabled && !tool
          ? (t, at) => {
              const place = t.kind === "place" ? places[t.index] : null;
              if (t.kind === "place" && !place) return;
              const target = place
                ? {
                    kind: "place" as const,
                    id: place.id ?? "",
                    name: place.name,
                    position: place.position,
                  }
                : (t as Exclude<typeof t, { kind: "place" }>);
              const menu = orderChoices(world, asset, target);
              if (!menu.choices.length) return;
              if (target.kind === "point" && menu.title === "Map point")
                return runChoice(menu.choices[0]);
              setOrderMenu({ ...at, ...menu });
            }
          : null,
    );
  });
  // Drag the selected unit's waypoints on the map.
  useEffect(() => {
    renderer.current?.setWaypointDrag(
      asset && enabled && !tool && !adding
        ? (index, east, north) =>
            command("route", {
              id: asset.id,
              points: asset.route.map((p, i) =>
                i === index ? [east, north, p[2]] : p,
              ),
              loop: asset.loop,
            })
        : null,
    );
  });
  useEffect(() => {
    if (selectedGroup && !groups.has(selectedGroup)) setSelectedGroup(null);
  }, [groups, selectedGroup]);
  useEffect(() => {
    if (selected && !world?.assets.some((a) => a.id === selected))
      setSelected(null);
  }, [world?.run_id, world?.assets.length]);
  useEffect(() => {
    setSelectedPlace(null);
    if (world?.assets.length) setSelected(world.assets[0].id);
  }, [world?.run_id]);
  useEffect(() => {
    const view = world?.scenario.view;
    if (view)
      setOptions((options) => ({
        ...options,
        bathymetry:
          typeof view.bathymetry === "boolean"
            ? view.bathymetry
            : options.bathymetry,
        contours:
          typeof view.contours === "boolean" ? view.contours : options.contours,
      }));
  }, [world?.scenario.id]);
  useEffect(() => saveViewOptions(options), [options]);
  useEffect(() => {
    if (!searchRequested || !rosterOpen || libraryOpen) return;
    searchInput.current?.focus();
    searchInput.current?.select();
    setSearchRequested(false);
  }, [searchRequested, rosterOpen, libraryOpen]);
  useEffect(() => {
    if (!rosterOpen || libraryOpen || !selected) return;
    document
      .getElementById(`roster-${selected}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selected, rosterOpen, libraryOpen]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => shortcutHandler.current(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  useEffect(() => {
    if (!helpOpen && !layersOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      if (!event.target.closest(".help-panel,.help-trigger"))
        setHelpOpen(false);
      if (!event.target.closest(".layers-panel,.layers-trigger"))
        setLayersOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [helpOpen, layersOpen]);
  const exportScenario = () => {
    if (!world) return;
    const scenario: Scenario = {
      ...world.scenario,
      assets: world.assets.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        team: a.team,
        position: a.position,
        heading: a.heading,
        speed: a.cruiseSpeed,
        route: a.route,
        loop: a.loop,
        ...(a.group ? { group: a.group } : {}),
      })),
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(scenario, null, 2)], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `${scenario.id}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importScenario = async (f: File | undefined) => {
    if (!f) return;
    try {
      const scenario = JSON.parse(await f.text());
      command("import_scenario", { scenario });
      setLibraryOpen(false);
      setSelected(null);
    } catch {
      setError("This file is not a valid JSON scenario.");
    }
    if (file.current) file.current.value = "";
  };
  const shown =
    world?.assets
      .filter(
        (a) =>
          visibleTo(a, options.viewSide) &&
          (filter === "all" || a.domain === filter) &&
          `${a.name} ${a.id} ${world.definitions[a.type].name}`
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      )
      .sort((a, b) => DOMAINS.indexOf(a.domain) - DOMAINS.indexOf(b.domain)) ??
    [];
  const referenceMatches = useMemo(
    () =>
      places
        .map((p, index) => ({ p, index }))
        .filter(({ p }) => matchesReference(p, query.trim())),
    [places, query],
  );
  const radarModels = useMemo(() => radarModelGroups(places), [places]);
  shortcutHandler.current = (event) => {
    const action = shortcutFor(event);
    if (!action) return;
    // Editors own Escape (for example, cancelling a route draft).
    if (action === "escape" && isTextEntry(event.target)) return;
    event.preventDefault();
    switch (action) {
      case "playback":
        if (enabled) command(world?.running ? "pause" : "play");
        break;
      case "focus":
        focus();
        break;
      case "follow":
        toggleFollow();
        break;
      case "overview":
        centerTheater();
        break;
      case "topDown":
        renderer.current?.topDown();
        break;
      case "labels":
        toggle("labels");
        break;
      case "placeLabels":
        toggle("placeLabels");
        break;
      case "routes":
        toggle("routes");
        break;
      case "bathymetry":
        toggle("bathymetry");
        break;
      case "search":
        openSearch();
        break;
      case "previous":
      case "next": {
        const candidates = (
          rosterOpen && !libraryOpen ? shown : (world?.assets ?? [])
        ).filter((a) => options.domains[a.domain]);
        const next = adjacentAsset(
          candidates,
          selected,
          action === "next" ? 1 : -1,
        );
        if (next) onSelect(next.id);
        break;
      }
      case "step":
        if (enabled && !world?.running) command("step");
        break;
      case "zoomIn":
        renderer.current?.zoom("in");
        break;
      case "zoomOut":
        renderer.current?.zoom("out");
        break;
      case "rate1":
      case "rate4":
      case "rate16":
        if (enabled) command("rate", { value: Number(action.slice(4)) });
        break;
      case "help":
        setHelpOpen((open) => !open);
        break;
      case "escape":
        if (helpOpen) setHelpOpen(false);
        else if (layersOpen) setLayersOpen(false);
        else if (libraryOpen) setLibraryOpen(false);
        else if (adding) setAdding(false);
        else if (rosterOpen) setRosterOpen(false);
        else clearSelection();
        renderer.current?.focusMap();
        break;
    }
  };
  const elapsedClock = world
    ? new Date(
        Date.parse(world.scenario.startTimeUTC || "2026-06-01T06:00:00Z") +
          world.time * 1000,
      )
        .toISOString()
        .slice(11, 19)
    : "06:00:00";

  const inspector =
    adding && world ? (
      <AddAsset
        world={world}
        terrain={terrain}
        enabled={enabled}
        onClose={() => setAdding(false)}
        onPick={(pick) => renderer.current?.setMoveTarget(pick)}
        onSelect={(id) => {
          onSelect(id);
          renderer.current?.focus(id);
        }}
        onSelectGroup={selectGroup}
        command={command}
      />
    ) : cell ? (
      <CellInspector
        cell={cell}
        terrain={world?.terrain}
        onFocus={focus}
        onClose={clearSelection}
      />
    ) : place && world ? (
      <PlaceInspector
        place={place}
        terrain={world.terrain}
        radarPreview={radarPreview}
        radarPreviewShown={radarPreviewShown}
        onRadarModel={setRadarModelId}
        onRadarPreviewShown={setRadarPreviewShown}
        threat={
          terrain &&
          place.kind === "military-site" &&
          affiliation(place) === "hostile"
            ? threat(
                place,
                Math.max(
                  place.position[2],
                  sampleTerrain(terrain, place.position[0], place.position[1]),
                ),
                threatCatalogue,
              )
            : null
        }
        facility={(() => {
          const f = world.facilities?.find((x) => x.id === place.id);
          return f
            ? {
                facility: f,
                used: world.assets.filter((a) => a.base === f.id).length,
              }
            : null;
        })()}
        following={following}
        onFocus={focus}
        onFollow={toggleFollow}
        onClose={clearSelection}
      />
    ) : selectedGroup && groupMembers.length && world ? (
      <GroupInspector
        name={selectedGroup}
        members={groupMembers}
        world={world}
        enabled={enabled}
        onSelect={focusAsset}
        onFocus={focus}
        onMove={(pick) => renderer.current?.setMoveTarget(pick)}
        onDraw={() =>
          setTool({
            kind: "route",
            ids: groupMembers.map((m) => m.id),
            label: selectedGroup,
          })
        }
        onClose={clearSelection}
        command={command}
      />
    ) : asset && world ? (
      <AssetInspector
        asset={asset}
        world={world}
        enabled={enabled}
        following={following}
        onFocus={focus}
        onFollow={toggleFollow}
        onClose={clearSelection}
        command={command}
        onError={setError}
        onSelectGroup={selectGroup}
        onDrawRoute={() =>
          setTool({ kind: "route", ids: [asset.id], label: asset.name })
        }
        onMove={() =>
          renderer.current?.setMoveTarget((east, north) =>
            command("route", {
              id: asset.id,
              points: [
                [
                  east,
                  north,
                  asset.domain === "air" || asset.domain === "subsurface"
                    ? asset.position[2]
                    : 0,
                ],
              ],
              loop: false,
            }),
          )
        }
      />
    ) : null;
  // Keep the last content while the panel slides out.
  if (inspector) lastInspector.current = inspector;
  return (
    <div
      className={`app ${asset || place || cell || adding || groupMembers.length ? "has-inspector" : "no-inspector"} ${rosterOpen || libraryOpen ? "" : "roster-collapsed"}`}
    >
      <header className="transport-bar">
        <div className="transport-status bar-start">
          <button
            className={rosterOpen ? "active" : ""}
            onClick={() => setRosterOpen(!rosterOpen)}
            title="Toggle asset roster · / to search"
            aria-expanded={rosterOpen}
          >
            <Users size={12} />
            Assets {world?.assets.length ?? 0}
          </button>
          <button
            className={adding ? "active" : ""}
            disabled={!enabled}
            onClick={() => (adding ? setAdding(false) : startAdding())}
            title="Add assets: pick a platform, then click the map"
          >
            <Plus size={12} />
            Add
          </button>
          <div
            className="segmented view-side"
            role="radiogroup"
            aria-label="Whose picture the map shows"
          >
            {(
              [
                ["all", "All", "Every unit"],
                ["blue", "Blue picture", "Friendly units and what they detect"],
                ["red", "Red picture", "Hostile units and what they detect"],
              ] as const
            ).map(([id, label, title]) => (
              <button
                key={id}
                role="radio"
                aria-checked={options.viewSide === id}
                className={`${options.viewSide === id ? "active" : ""} side-${id}`}
                title={title}
                onClick={() => setOptions((o) => ({ ...o, viewSide: id }))}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="transport-status bar-end">
          <div className="playback-controls">
            <time
              className="sim-time"
              title="Elapsed simulation time · exercise clock (Zulu)"
            >
              T+{formatTime(scrub ?? world?.time ?? 0)}
              <span>{elapsedClock}Z</span>
            </time>
            {world?.history && world.history[1] - world.history[0] >= 10 && (
              <input
                type="range"
                className="replay-scrub"
                aria-label="Replay: drag back through the run"
                title="Drag back through the run; release to continue from there"
                disabled={!enabled}
                min={world.history[0]}
                max={world.history[1]}
                step={10}
                value={scrub ?? world.time}
                onChange={(e) => setScrub(Number(e.target.value))}
                onPointerUp={() => {
                  if (scrub !== null && scrub < world.time - 1)
                    command("seek", { time: scrub });
                  setScrub(null);
                }}
                onKeyUp={(e) => {
                  if (!e.key.startsWith("Arrow") || scrub === null) return;
                  command("seek", { time: scrub });
                  setScrub(null);
                }}
              />
            )}
            <span className="toolbar-divider" />
            <button
              className={`run-button ${world?.running ? "running" : ""}`}
              disabled={!enabled}
              onClick={() => command(world?.running ? "pause" : "play")}
              title="Space: run or pause"
            >
              {world?.running ? (
                <Pause size={14} fill="currentColor" />
              ) : (
                <Play size={14} fill="currentColor" />
              )}
              <span>{world?.running ? "Pause" : "Run"}</span>
            </button>
            <div className="rate-control" aria-label="Simulation speed">
              {[1, 4, 16].map((rate) => (
                <button
                  disabled={!enabled}
                  className={world?.rate === rate ? "active" : ""}
                  key={rate}
                  title={`${rate}× speed (${[1, 4, 16].indexOf(rate) + 1})`}
                  aria-pressed={world?.rate === rate}
                  onClick={() => command("rate", { value: rate })}
                >
                  {rate}×
                </button>
              ))}
            </div>
          </div>
          <button
            className="icon-button theme-trigger"
            title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            onClick={toggleTheme}
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <button
            className="icon-button help-trigger"
            title="Controls and shortcuts (?)"
            aria-label="Controls and shortcuts"
            aria-expanded={helpOpen}
            onClick={() => setHelpOpen(!helpOpen)}
          >
            <CircleHelp size={14} />
          </button>
        </div>
      </header>
      {(error || terrainError || sceneError || placesError) && (
        <div className="error-banner" role="alert">
          <span>{error || terrainError || sceneError || placesError}</span>
          <button
            className="icon-button"
            title="Dismiss error"
            onClick={() => {
              setError("");
              setSceneError("");
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <div className="work-area">
        <aside
          className="roster-panel"
          aria-label={libraryOpen ? "Scenario library" : "Order of battle"}
        >
          {libraryOpen ? (
            <>
              <div className="panel-title">
                <h2>Scenario library</h2>
                <button
                  className="icon-button"
                  title="Close library"
                  onClick={() => setLibraryOpen(false)}
                >
                  <X size={15} />
                </button>
              </div>
              <p className="library-intro">
                Load an exercise in a paused state, then run it when you’re
                ready.
              </p>
              <div className="scenario-list">
                {world?.catalog.map((s) => (
                  <button
                    key={s.id}
                    disabled={!enabled}
                    className={`scenario-card ${world.scenario.id === s.id ? "current" : ""}`}
                    onClick={() => {
                      command("load_scenario", { id: s.id });
                      setLibraryOpen(false);
                      setSelected(null);
                    }}
                  >
                    <span className="scenario-thumbnail">
                      <Mountain size={30} strokeWidth={1} />
                      <span>{s.assetCount} assets</span>
                    </span>
                    <strong>{s.name}</strong>
                    <span>{s.subtitle}</span>
                    <span className="load-label">
                      Load scenario <ChevronRight size={12} />
                    </span>
                  </button>
                ))}
              </div>
              {world && (
                <section className="scenario-details">
                  <h3>About this scenario</h3>
                  <p>{world.scenario.description}</p>
                  <dl className="data-list">
                    <div>
                      <dt>Region</dt>
                      <dd>{world.terrain.name}</dd>
                    </div>
                    <div>
                      <dt>Land</dt>
                      <dd>
                        {world.terrain.landDetailSpacingMeters
                          ? `${world.terrain.landSourceName ?? "Laser DTM"} · ${world.terrain.landDetailSpacingMeters.toFixed(0)} m`
                          : "Real elevation data"}
                      </dd>
                    </div>
                    <div>
                      <dt>Seabed</dt>
                      <dd>
                        {world.terrain.bathymetryResolutionMeters ?? "—"} m ·{" "}
                        {world.terrain.bathymetryCoveragePercent?.toFixed(0) ??
                          "—"}
                        % covered
                      </dd>
                    </div>
                    <div>
                      <dt>Scale</dt>
                      <dd>True scale, {RELIEF}:1 vertical</dd>
                    </div>
                  </dl>
                </section>
              )}
              <div className="content-actions">
                <button
                  disabled={!enabled}
                  onClick={() => file.current?.click()}
                >
                  <FileUp size={14} />
                  Import scenario JSON
                </button>
                <button disabled={!world} onClick={exportScenario}>
                  <Download size={14} />
                  Export current scenario
                </button>
                <button
                  disabled={!enabled}
                  onClick={() => command("reload_content")}
                >
                  <RefreshCw size={14} />
                  Reload content files
                </button>
                <p>
                  Scenarios and platform types are discovered from the content/
                  folder. Reload after editing files.
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="panel-tabs" role="tablist">
                {(
                  [
                    ["assets", "Assets", world?.assets.length ?? 0],
                    ["places", "Places", places.length],
                  ] as const
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={rosterTab === id}
                    className={rosterTab === id ? "active" : ""}
                    onClick={() => {
                      setRosterTab(id);
                      setQuery("");
                    }}
                  >
                    {label}
                    <span className="count-badge">
                      {count.toLocaleString()}
                    </span>
                  </button>
                ))}
                <button
                  role="tab"
                  aria-selected={false}
                  title="Load, import or export a scenario"
                  onClick={() => setLibraryOpen(true)}
                >
                  Scenarios
                </button>
              </div>
              <div className="roster-search">
                <Search size={13} />
                <input
                  ref={searchInput}
                  aria-label={
                    rosterTab === "assets" ? "Find an asset" : "Find a place"
                  }
                  placeholder={
                    rosterTab === "assets"
                      ? "Find asset… (/)"
                      : "Find airfield, port, radar…"
                  }
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.isDefaultPrevented() || e.nativeEvent.isComposing)
                      return;
                    if (
                      rosterTab === "assets" &&
                      (e.key === "ArrowDown" || e.key === "ArrowUp")
                    ) {
                      e.preventDefault();
                      const next = adjacentAsset(
                        shown,
                        selected,
                        e.key === "ArrowDown" ? 1 : -1,
                      );
                      if (next) onSelect(next.id);
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      const target =
                        rosterTab === "assets" &&
                        (shown.find((a) => a.id === selected) ?? shown[0]);
                      if (target) focusAsset(target.id);
                      else {
                        const index = referenceMatches[0]?.index ?? -1;
                        if (index >= 0) focusPlace(index);
                      }
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      if (query) setQuery("");
                      else {
                        setRosterOpen(false);
                        renderer.current?.focusMap();
                      }
                    }
                  }}
                />
                {query && (
                  <button
                    className="icon-button search-clear"
                    aria-label="Clear asset search"
                    onClick={() => {
                      setQuery("");
                      searchInput.current?.focus();
                    }}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
              {rosterTab === "assets" && (
                <div className="domain-filters">
                  <button
                    className={filter === "all" ? "active" : ""}
                    onClick={() => setFilter("all")}
                  >
                    All
                  </button>
                  {DOMAINS.map((d) => (
                    <button
                      key={d}
                      className={filter === d ? "active" : ""}
                      title={DOMAIN_NAMES[d]}
                      aria-label={`Filter ${DOMAIN_NAMES[d]}`}
                      onClick={() => setFilter(d)}
                    >
                      <DomainIcon domain={d} size={14} />
                    </button>
                  ))}
                </div>
              )}
              <div className="asset-list">
                {rosterTab === "assets" && filter === "all" && !query && (
                  <TaskGroups
                    groups={groups}
                    side={options.viewSide}
                    selected={selectedGroup}
                    onSelect={selectGroup}
                  />
                )}
                {rosterTab === "assets" &&
                  DOMAINS.filter((d) => filter === "all" || filter === d).map(
                    (domain) => {
                      const assets = shown.filter((a) => a.domain === domain);
                      if (!assets.length) return null;
                      return (
                        <section className="domain-group" key={domain}>
                          <div className="domain-heading">
                            <DomainIcon domain={domain} size={13} />
                            <h3>{DOMAIN_NAMES[domain]}</h3>
                            <span>{assets.length}</span>
                          </div>
                          {assets.map((a) => (
                            <div
                              className={`unit-row ${selected === a.id ? "selected" : ""}`}
                              id={`roster-${a.id}`}
                              key={a.id}
                            >
                              <button
                                className="unit-main"
                                aria-pressed={selected === a.id}
                                title="Click to inspect · Double-click to anchor the camera"
                                onClick={() => onSelect(a.id)}
                                onDoubleClick={() => focusAsset(a.id)}
                              >
                                <span className="unit-symbol">
                                  <UnitIcon asset={a} size={18} />
                                </span>
                                <span className="unit-copy">
                                  <strong>{a.name}</strong>
                                  <span>
                                    {a.id} · {world!.definitions[a.type].name}
                                  </span>
                                </span>
                              </button>
                              <button
                                className="unit-focus"
                                title={`Focus ${a.name}`}
                                aria-label={`Focus ${a.name}`}
                                onClick={() => focusAsset(a.id)}
                              >
                                <Crosshair size={13} />
                              </button>
                            </div>
                          ))}
                        </section>
                      );
                    },
                  )}
                {rosterTab === "places" && !query && (
                  <RadarModelCatalogue groups={radarModels} onFind={setQuery} />
                )}
                {rosterTab === "places" && (
                  <section className="domain-group">
                    <div className="domain-heading">
                      <Compass size={13} />
                      <h3>{query ? "Matching places" : "All places"}</h3>
                      <span>{referenceMatches.length.toLocaleString()}</span>
                    </div>
                    {referenceMatches.slice(0, 120).map(({ p, index }) => (
                      <div
                        className={`unit-row ${selectedPlace === index ? "selected" : ""}`}
                        key={index}
                      >
                        <button
                          className="unit-main"
                          onClick={() => selectPlace(index)}
                          onDoubleClick={() => focusPlace(index)}
                          aria-pressed={selectedPlace === index}
                          title="Inspect reference · Double-click to anchor"
                        >
                          <span className="unit-symbol">
                            <Compass size={16} />
                          </span>
                          <span className="unit-copy">
                            <strong>{p.name}</strong>
                            <span>{radarModelSummary(p)}</span>
                          </span>
                        </button>
                        <button
                          className="unit-focus"
                          title={`Focus ${p.name}`}
                          aria-label={`Focus ${p.name}`}
                          onClick={() => focusPlace(index)}
                        >
                          <Crosshair size={13} />
                        </button>
                      </div>
                    ))}
                    {referenceMatches.length > 120 && (
                      <p className="reference-list-note">
                        Showing the first 120. Search by name or place type to
                        narrow the results.
                      </p>
                    )}
                  </section>
                )}
                {rosterTab === "assets" && !shown.length && (
                  <div className="empty-list">
                    {world
                      ? world.assets.length
                        ? "No assets match your search."
                        : "No assets yet. Add some below."
                      : "Connecting to the simulation engine…"}
                    {world && (query || filter !== "all") && (
                      <button
                        onClick={() => {
                          setQuery("");
                          setFilter("all");
                          searchInput.current?.focus();
                        }}
                      >
                        Clear search & filters
                      </button>
                    )}
                  </div>
                )}
              </div>
              {rosterTab === "assets" && (
                <button
                  className="add-unit"
                  disabled={!enabled}
                  onClick={startAdding}
                >
                  <Plus size={14} />
                  Add assets
                </button>
              )}
            </>
          )}
        </aside>
        <main className="theater-main">
          <div className="scene-container">
            {orderMenu && (
              <OrderMenu
                key={`${orderMenu.x},${orderMenu.y}`}
                {...orderMenu}
                onChoose={runChoice}
                onClose={() => setOrderMenu(null)}
              />
            )}
            {terrain && world ? (
              <SceneView
                theme={theme}
                terrain={terrain}
                world={displayWorld!}
                selected={selected}
                selectedPlace={selectedPlace}
                selectedCell={cell?.key ?? null}
                threatCatalogue={threatCatalogue}
                radarPreview={radarPreviewShown ? radarPreview : null}
                options={options}
                onSelect={onSelect}
                onActivate={focusAsset}
                onFollowChange={setFollowing}
                onPlaceSelect={selectPlace}
                onPlaceActivate={focusPlace}
                onCellSelect={selectCell}
                onCloudStatus={setCloudStatus}
                onReady={onReady}
                onStats={() => {}}
                onError={setSceneError}
              />
            ) : (
              <div className="scene-loading">
                <Mountain size={42} strokeWidth={1} />
                <h2>
                  {world
                    ? "Loading elevation mesh"
                    : "Connecting to the theater"}
                </h2>
                <p>
                  {world
                    ? "Building the real terrain, shoreline and contour layers."
                    : "Start the Rust theater server to load the exercise."}
                </p>
              </div>
            )}
            {following && (asset || place) && (
              <div className="view-state">
                <span className="anchor-state">
                  ANCHORED · {(asset || place)!.name}
                </span>
              </div>
            )}
            <MapCompass renderer={renderer} />
            {tool && world && (
              <MapTools
                tool={tool}
                renderer={renderer}
                assets={world.assets}
                selected={asset}
                onExit={() => setTool(null)}
                command={command}
              />
            )}
            {radarPreview && radarPreviewShown ? (
              <div className="radar-range-legend" role="status">
                <strong>{radarPreview.name} · range preview</strong>
                <span>
                  {radarPreview.rotating
                    ? "Blue dome · illustrative sweep"
                    : "Local LOS floor · fixed-array sectors unresolved"}
                </span>
                <span>
                  {radarPreview.assumed
                    ? "Assumed 300 km · model and actual range unverified"
                    : "Historical range report · not actual detection coverage"}
                </span>
              </div>
            ) : options.friendlyRadarRings && radarModels.length > 0 ? (
              <div className="radar-range-legend" role="status">
                <strong>Taiwan radar rings · maximum model range</strong>
                <span>
                  Blue: dated model reports · dashed: assumed or disputed
                </span>
                <span>Matches dome extent · fixed-array sectors omitted</span>
              </div>
            ) : null}
            <div className="map-navigation">
              <button
                className={options.bathymetry ? "active" : ""}
                title="Show seabed depth · B"
                aria-label="Show seabed depth"
                aria-pressed={options.bathymetry}
                onClick={() => toggle("bathymetry")}
              >
                <Mountain size={15} />
              </button>
              <span />
              <button
                className={tool?.kind === "ruler" ? "active" : ""}
                title="Measure range and bearing"
                aria-label="Measure range and bearing"
                aria-pressed={tool?.kind === "ruler"}
                onClick={() => {
                  setAdding(false);
                  setTool(tool?.kind === "ruler" ? null : { kind: "ruler" });
                }}
              >
                <Ruler size={15} />
              </button>
              <span />
              <button
                className={options.gridInspect ? "active" : ""}
                title="Square details on hover"
                aria-label="Square details on hover"
                aria-pressed={options.gridInspect}
                onClick={() =>
                  setOptions((o) => ({ ...o, gridInspect: !o.gridInspect }))
                }
              >
                <SquareDashedMousePointer size={15} />
              </button>
              {WEATHER_BUTTONS.map(([id, Icon]) => (
                <button
                  key={id}
                  className={options.weather === id ? "active" : ""}
                  title={`${WEATHER_LAYERS[id].label} layer`}
                  aria-label={`${WEATHER_LAYERS[id].label} layer`}
                  aria-pressed={options.weather === id}
                  onClick={() =>
                    setOptions((o) => ({
                      ...o,
                      weather: o.weather === id ? null : id,
                    }))
                  }
                >
                  <Icon size={15} />
                </button>
              ))}
              <span />
              <button
                className={`layers-trigger ${layersOpen ? "active" : ""}`}
                aria-expanded={layersOpen}
                title="Choose what the map shows"
                aria-label="Map layers"
                onClick={() => setLayersOpen(!layersOpen)}
              >
                <Layers size={15} />
              </button>
            </div>
            {options.weather && (
              <div
                className={`weather-legend${options.weather === "cloud" ? " cloud-observations" : ""}`}
                aria-live="polite"
              >
                <strong>{WEATHER_LAYERS[options.weather].label}</strong>
                {options.weather !== "cloud" && (
                  <span
                    className="weather-ramp"
                    style={{
                      background: `linear-gradient(to right, ${WEATHER_LAYERS[options.weather].colors.join(", ")})`,
                    }}
                  />
                )}
                {options.weather === "cloud" ? (
                  <span className="weather-note">{cloudStatus}</span>
                ) : (
                  WEATHER_LAYERS[options.weather].note && (
                    <span className="weather-note">
                      {WEATHER_LAYERS[options.weather].note}
                    </span>
                  )
                )}
                {options.weather !== "cloud" && (
                  <span className="weather-range">
                    <span>{WEATHER_LAYERS[options.weather].range[0]}</span>
                    <span>
                      {WEATHER_LAYERS[options.weather].range[1]}
                      {WEATHER_LAYERS[options.weather].unit === "%"
                        ? ""
                        : "+"}{" "}
                      {WEATHER_LAYERS[options.weather].unit}
                    </span>
                  </span>
                )}
              </div>
            )}
            <div
              className={`layers-panel ${layersOpen ? "open" : ""}`}
              aria-hidden={!layersOpen}
            >
              <div className="popover-title">
                <strong>Display layers</strong>
                <button
                  className="icon-button"
                  title="Close layers"
                  onClick={() => setLayersOpen(false)}
                >
                  <X size={13} />
                </button>
              </div>
              {(
                [
                  [
                    "Labels",
                    [
                      ["labels", "Asset labels (L)", Eye],
                      ["placeLabels", "Place names (⇧L)", Compass],
                    ],
                  ],
                  [
                    "Map",
                    [
                      ["grid", "Distance grid", Grid2X2],
                      ["contours", "Land & seabed contours", Mountain],
                      ["bathymetry", "Seabed cutaway (B)", Layers],
                      ["structures", "Cities, roads & airfields", Box],
                    ],
                  ],
                  [
                    "Facilities",
                    [
                      ["aerodromes", "Airports & airbases", Plane],
                      ["ports", "Ports & naval bases", Anchor],
                      ["militarySites", "Military sites", Shield],
                      ["threats", "Hostile radar & missile rings", Radar],
                      ["friendlyRadarRings", "Taiwan radar rings", Radar],
                      ["radarSweep", "Radar sweep animation", RotateCw],
                    ],
                  ],
                  [
                    "Planning",
                    [
                      ["routes", "All patrol routes (R)", Route],
                      ["coverage", "Selected coverage radius", Target],
                    ],
                  ],
                ] as const
              ).map(([group, items]) => (
                <fieldset key={group} className="layer-group">
                  <legend>{group}</legend>
                  {items.map(([key, label, Icon]) => (
                    <label key={key}>
                      <Icon size={13} />
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        checked={options[key]}
                        onChange={() => toggle(key)}
                      />
                    </label>
                  ))}
                </fieldset>
              ))}
              <fieldset className="layer-group">
                <legend>Assets</legend>
                {DOMAINS.map((d) => (
                  <label key={d}>
                    <DomainIcon domain={d} size={13} />
                    <span>{DOMAIN_NAMES[d]}</span>
                    <input
                      type="checkbox"
                      checked={options.domains[d]}
                      onChange={() =>
                        setOptions((o) => ({
                          ...o,
                          domains: { ...o.domains, [d]: !o.domains[d] },
                        }))
                      }
                    />
                  </label>
                ))}
              </fieldset>
              <div className="layer-separator" />
              <div className="layer-preferences">
                <span>Remembered on this browser</span>
                <button
                  className="text-button"
                  onClick={() =>
                    setOptions({
                      ...DEFAULT_VIEW,
                      domains: { ...DEFAULT_VIEW.domains },
                    })
                  }
                >
                  Reset layers
                </button>
              </div>
            </div>
            <div className="map-legend">
              {(
                [
                  [
                    "friend",
                    "Friendly",
                    '<rect x="3" y="7" width="26" height="18"/>',
                  ],
                  ["hostile", "Hostile", '<path d="M16 3 29 16 16 29 3 16Z"/>'],
                  [
                    "neutral",
                    "Neutral",
                    '<rect x="6" y="6" width="20" height="20"/>',
                  ],
                ] as const
              ).map(([side, name, frame]) => (
                <span key={side} className={`legend-${side}`}>
                  <svg
                    viewBox="0 0 32 32"
                    aria-hidden="true"
                    dangerouslySetInnerHTML={{ __html: frame }}
                  />
                  {name}
                </span>
              ))}
              {options.bathymetry && world?.terrain.zeroIsNoData && (
                <span title="No seabed coverage. Waterborne routes remain blocked.">
                  <i className="depth-unknown-swatch" />
                  Depth unknown
                </span>
              )}
            </div>
            {options.bathymetry && world?.terrain.id === "taiwan-strait" && (
              <div className="seabed-depth-legend">
                <strong>Seabed depth</strong>
                <span>Contour labels in metres below sea level</span>
                <span>10 · 20 · 30 · 50 · 75 · 100 · 150 · 200 m</span>
                <a
                  href="https://www.ncei.noaa.gov/products/etopo-global-relief-model"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  NOAA ETOPO 2022 · 15 arc-second model
                </a>
                <span>True 1:1 scale · contours and relief show depth</span>
              </div>
            )}
          </div>
          <div className={`event-dock ${eventsOpen ? "expanded" : ""}`}>
            <div className="event-dock-bar">
              <button
                className="event-dock-header"
                onClick={() => setEventsOpen(!eventsOpen)}
              >
                <Activity size={12} />
                <span>Simulation events</span>
                <span className="latest-event">
                  {world?.events.at(-1)?.text ?? "Waiting for the engine"}
                </span>
                <span>
                  {eventsOpen ? (
                    <ChevronDown size={12} />
                  ) : (
                    <ChevronRight size={12} />
                  )}
                </span>
              </button>
              <span
                className="data-credit"
                title={`${world?.terrain.attributionShort ?? ""} · ${(
                  world?.terrain.landDetailSpacingMeters ??
                  world?.terrain.sampleSpacingMeters
                )?.toFixed(
                  0,
                )} m land · ${world?.terrain.bathymetryResolutionMeters ?? "—"} m seabed`}
              >
                {world?.terrain.id === "taiwan-strait" && (
                  <>
                    <a
                      href="https://www.openstreetmap.org/copyright"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      © OpenStreetMap
                    </a>
                    {" · "}
                    {world.terrain.buildingManifest && (
                      <>
                        <a
                          href="https://docs.overturemaps.org/attribution/"
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Additional building footprints: Overture Maps · Qian Shi et al. · ODbL / CC BY 4.0"
                        >
                          Overture
                        </a>
                        {" · "}
                      </>
                    )}
                  </>
                )}
                {world?.terrain.attributionShort ?? "Terrain data"}
              </span>
            </div>
            {eventsOpen && (
              <div className="event-rows">
                {world?.events
                  .slice()
                  .reverse()
                  .map((e, i) => (
                    <div key={`${e.time}-${i}`}>
                      <time>{formatTime(e.time)}</time>
                      <span>{e.text}</span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </main>
        <aside
          className="inspector-panel"
          aria-label="Inspector"
          aria-hidden={!inspector}
        >
          {inspector ?? lastInspector.current}
        </aside>
      </div>
      <div
        className={`help-panel ${helpOpen ? "open" : ""}`}
        aria-hidden={!helpOpen}
        role="dialog"
        aria-label="Navigation and controls"
      >
        <div className="popover-title">
          <strong>Navigation & controls</strong>
          <button
            className="icon-button"
            title="Close help"
            onClick={() => setHelpOpen(false)}
          >
            <X size={14} />
          </button>
        </div>
        <dl>
          <div>
            <dt>Orbit</dt>
            <dd>Left-drag</dd>
          </div>
          <div>
            <dt>Pan</dt>
            <dd>Middle- or right-drag</dd>
          </div>
          <div>
            <dt>Move across map</dt>
            <dd>
              <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd>
            </dd>
          </div>
          <div>
            <dt>Move down / up</dt>
            <dd>
              <kbd>Q</kbd> / <kbd>E</kbd>
            </dd>
          </div>
          <div>
            <dt>Move faster</dt>
            <dd>
              Hold <kbd>Shift</kbd>
            </dd>
          </div>
          <div>
            <dt>Zoom</dt>
            <dd>Scroll or pinch toward cursor</dd>
          </div>
          <div>
            <dt>Select / inspect</dt>
            <dd>Click an asset</dd>
          </div>
          <div>
            <dt>Clear selection</dt>
            <dd>Click empty map space</dd>
          </div>
          <div>
            <dt>Order selected asset</dt>
            <dd>
              Right-click map: move (aircraft orbit) · airfield: land · harbour:
              dock · transport: embark
            </dd>
          </div>
          <div>
            <dt>Draw a route</dt>
            <dd>
              Route › Draw, click waypoints · <kbd>Enter</kbd> go · <kbd>⌫</kbd>{" "}
              undo
            </dd>
          </div>
          <div>
            <dt>Move a waypoint</dt>
            <dd>Drag it on the map (selected unit)</dd>
          </div>
          <div>
            <dt>Measure range & bearing</dt>
            <dd>Ruler on the map toolbar, click two points</dd>
          </div>
          <div>
            <dt>Order a task group</dt>
            <dd>Select the group, right-click the map: moves in formation</dd>
          </div>
          <div>
            <dt>Blue / Red picture</dt>
            <dd>Top bar: show only what one side has detected</dd>
          </div>
          <div>
            <dt>Anchor & orbit asset</dt>
            <dd>
              Double-click or <kbd>F</kbd>
            </dd>
          </div>
          <div>
            <dt>Release / restore anchor</dt>
            <dd>
              <kbd>Shift</kbd> + <kbd>F</kbd>
            </dd>
          </div>
          <div>
            <dt>Find an asset</dt>
            <dd>
              <kbd>/</kbd> · ↑↓ select · Enter focus
            </dd>
          </div>
          <div>
            <dt>Previous / next asset</dt>
            <dd>
              <kbd>[</kbd> / <kbd>]</kbd>
            </dd>
          </div>
          <div>
            <dt>Center theater / reset camera</dt>
            <dd>
              <kbd>H</kbd>
            </dd>
          </div>
          <div>
            <dt>Top-down view</dt>
            <dd>
              <kbd>T</kbd>
            </dd>
          </div>
          <div>
            <dt>Zoom in / out</dt>
            <dd>
              <kbd>+</kbd> / <kbd>−</kbd>
            </dd>
          </div>
          <div>
            <dt>Run / pause</dt>
            <dd>
              <kbd>Space</kbd>
            </dd>
          </div>
          <div>
            <dt>Step one second (paused)</dt>
            <dd>
              <kbd>.</kbd>
            </dd>
          </div>
          <div>
            <dt>Speed 1× / 4× / 16×</dt>
            <dd>
              <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd>
            </dd>
          </div>
          <div>
            <dt>Toggle asset labels</dt>
            <dd>
              <kbd>L</kbd>
            </dd>
          </div>
          <div>
            <dt>Toggle place names</dt>
            <dd>
              <kbd>Shift</kbd> + <kbd>L</kbd>
            </dd>
          </div>
          <div>
            <dt>Grid square details</dt>
            <dd>Click a square · hover details: button, bottom right</dd>
          </div>
          <div>
            <dt>Routes / seabed</dt>
            <dd>
              <kbd>R</kbd> / <kbd>B</kbd>
            </dd>
          </div>
          <div>
            <dt>Show / hide help</dt>
            <dd>
              <kbd>?</kbd>
            </dd>
          </div>
          <div>
            <dt>Close panel, then selection</dt>
            <dd>
              <kbd>Esc</kbd>
            </dd>
          </div>
        </dl>
        <p>
          Double-click anchors the camera to an asset. Left-drag to orbit and
          scroll to zoom while it stays centered, even as it moves.
          Right/middle-drag or WASD releases the anchor. Press H or Center
          theater to reset the view.
        </p>
        <p>
          Pause freezes simulation time and unit motion. Camera navigation
          remains available. Terrain heights, depths and asset altitudes use the
          same metre scale as horizontal distances. Tactical symbols keep a
          readable screen size while zooming.
        </p>
      </div>
      <input
        className="visually-hidden"
        type="file"
        ref={file}
        accept=".json,application/json"
        onChange={(e) => void importScenario(e.target.files?.[0])}
      />
    </div>
  );
}
