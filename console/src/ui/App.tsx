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
  Expand,
  Eye,
  FileUp,
  FolderOpen,
  Grid2X2,
  Layers,
  Maximize2,
  Minus,
  Mountain,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Route,
  Search,
  Settings2,
  SkipForward,
  Target,
  X,
  Plane,
  Anchor,
  Shield,
  Radar,
  Users,
  Fullscreen,
  PanelsTopLeft,
} from "lucide-react";
import { SceneView } from "../scene/SceneView";
import { TheaterRenderer, RELIEF } from "../scene/TheaterRenderer";
import {
  DOMAINS,
  DOMAIN_NAMES,
  formatTime,
  TEAM_COLORS,
} from "../simulation/types";
import type { Domain, Scenario, ViewOptions } from "../simulation/types";
import { useTerrain, useWorld } from "../simulation/useWorld";
import { useRegionalPlaces } from "../simulation/useRegionalPlaces";
import { mergeRegionalPlaces } from "../simulation/RegionalPlaces";
import { DomainIcon, UnitIcon } from "./DomainIcon";
import { AssetInspector } from "./AssetInspector";
import { PlaceInspector } from "./PlaceInspector";
import { AddAsset } from "./AddAsset";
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
  const { world, connected, stale, error, setError, command } = useWorld();
  const { terrain, error: terrainError } = useTerrain(world?.terrain);
  const { places: regionalPlaces, error: placesError } = useRegionalPlaces(
    world?.terrain.id,
  );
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
  const [selectedPlace, setSelectedPlace] = useState<number | null>(null);
  const place = selectedPlace === null ? null : (places[selectedPlace] ?? null);
  const [filter, setFilter] = useState<Domain | "all">("all");
  const [options, setOptions] = useState<ViewOptions>(() => readViewOptions());
  const [mapOnly, setMapOnly] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false),
    [libraryOpen, setLibraryOpen] = useState(false),
    [adding, setAdding] = useState(false),
    [helpOpen, setHelpOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [searchRequested, setSearchRequested] = useState(false);
  const [fps, setFps] = useState(0),
    [following, setFollowing] = useState(false),
    [eventsOpen, setEventsOpen] = useState(false),
    [sceneError, setSceneError] = useState("");
  const renderer = useRef<TheaterRenderer | null>(null),
    file = useRef<HTMLInputElement>(null),
    searchInput = useRef<HTMLInputElement>(null);
  const shortcutHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  const asset = world?.assets.find((a) => a.id === selected) ?? null;
  const cameraScope = world?.scenario.harbour ? "harbour" : "theater";
  const enabled = connected && !stale && !!world && !world.replay;
  const onReady = useCallback((instance: TheaterRenderer | null) => {
    renderer.current = instance;
  }, []);
  const onStats = useCallback((n: number) => {
    setFps(n);
  }, []);
  const onSelect = (id: string | null) => {
    setSelectedPlace(null);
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
    setSelectedPlace(index);
  };
  const focusPlace = (index: number) => {
    const point = places[index];
    if (!point) return;
    selectPlace(index);
    renderer.current?.focusPlace(point.position);
    renderer.current?.focusMap();
  };
  const clearSelection = () => {
    setSelectedPlace(null);
    setSelected(null);
    renderer.current?.setSelected(null, true);
    setFollowing(false);
  };
  const focus = () => {
    if (selectedPlace !== null) focusPlace(selectedPlace);
    else if (asset) focusAsset(asset.id);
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
  const openSearch = () => {
    setLibraryOpen(false);
    setRosterOpen(true);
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
      | "threats",
  ) => setOptions((o) => ({ ...o, [key]: !o[key] }));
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
        .filter(({ p }) =>
          `${p.name} ${p.localName ?? ""} ${p.kind ?? ""}`
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
        ),
    [places, query],
  );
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

  return (
    <div
      className={`app ${asset || place || adding ? "has-inspector" : ""} ${rosterOpen || libraryOpen ? "" : "roster-collapsed"}`}
    >
      <header className="app-bar">
        <a className="brand" href="/">
          <Box size={20} strokeWidth={1.4} />
          <strong>THEATER</strong>
          <span>Multi-domain simulation</span>
        </a>
        <div className="app-bar-right">
          <span className="prototype-label">LOCAL EXERCISE</span>
          <button
            className="icon-button help-trigger"
            title="Controls and shortcuts (?)"
            aria-label="Controls and shortcuts"
            aria-expanded={helpOpen}
            onClick={() => setHelpOpen(!helpOpen)}
          >
            <CircleHelp size={16} />
          </button>
        </div>
      </header>
      <div className="transport-bar">
        <div className="playback-controls">
          <button
            className={`run-button ${world?.running ? "running" : ""}`}
            disabled={!enabled}
            onClick={() => command(world?.running ? "pause" : "play")}
            title="Space: play or pause"
          >
            {world?.running ? (
              <Pause size={14} fill="currentColor" />
            ) : (
              <Play size={14} fill="currentColor" />
            )}
            <span>{world?.running ? "Pause" : "Run"}</span>
          </button>
          <button
            className="icon-button"
            disabled={!enabled || world?.running}
            title="Advance one simulated second (.)"
            onClick={() => command("step")}
          >
            <SkipForward size={15} />
          </button>
          <button
            className="icon-button"
            disabled={!enabled}
            title="Restart scenario, paused"
            onClick={() => {
              command("reset");
              setSelected(null);
            }}
          >
            <RotateCcw size={14} />
          </button>
          <span className="toolbar-divider" />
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
          <span className="toolbar-divider" />
          <time className="sim-time">{formatTime(world?.time ?? 0)}</time>
        </div>
        <button
          className={`scenario-button ${libraryOpen ? "active" : ""}`}
          onClick={() => setLibraryOpen(!libraryOpen)}
        >
          <FolderOpen size={14} />
          <span>{world?.scenario.name ?? "Scenario library"}</span>
          <ChevronDown size={13} />
        </button>
        <div className="transport-status">
          <button
            className={rosterOpen ? "active" : ""}
            onClick={() => setRosterOpen(!rosterOpen)}
            title="Toggle asset roster · / to search"
            aria-expanded={rosterOpen}
          >
            <Layers size={12} />
            Assets {world?.assets.length ?? 0}
          </button>
          <span className={`link-dot ${connected && !stale ? "live" : ""}`} />
          <span>
            {!connected
              ? "Reconnecting"
              : !world
                ? "Waiting for engine"
                : stale
                  ? "Stale world data"
                  : world.replay
                    ? "Recorded replay"
                    : "Engine connected"}
          </span>
          <span className="utc-clock">{elapsedClock} Z</span>
        </div>
      </div>
      {(error || terrainError || sceneError) && (
        <div className="error-banner" role="alert">
          <span>{error || terrainError || sceneError}</span>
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
                    <p>{s.description}</p>
                    <span className="load-label">
                      Load scenario <ChevronRight size={12} />
                    </span>
                  </button>
                ))}
              </div>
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
              <div className="panel-title">
                <h2>Order of battle</h2>
                <span className="count-badge">{world?.assets.length ?? 0}</span>
              </div>
              <div className="roster-search">
                <Search size={13} />
                <input
                  ref={searchInput}
                  aria-label="Find an asset or reference location"
                  placeholder="Find asset or location… (/)"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.isDefaultPrevented() || e.nativeEvent.isComposing)
                      return;
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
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
                        shown.find((a) => a.id === selected) ?? shown[0];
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
              <p className="roster-hint" aria-live="polite">
                {shown.length} matching · ↑↓ select · Enter focus
              </p>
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
              <div className="asset-list">
                {DOMAINS.filter((d) => filter === "all" || filter === d).map(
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
                {filter === "all" && places.some((p) => p.kind) && (
                  <section className="domain-group">
                    <div className="domain-heading">
                      <Compass size={13} />
                      <h3>Reference locations</h3>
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
                            <span>
                              {p.kind?.replaceAll("-", " ") ??
                                "Geographic reference"}
                            </span>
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
                {!shown.length &&
                  !(filter === "all" && referenceMatches.length > 0) && (
                    <div className="empty-list">
                      {world
                        ? world.assets.length
                          ? "No assets match your search."
                          : "This scenario has no assets. Add one to get started."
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
              <button
                className="add-unit"
                disabled={!enabled}
                onClick={() => {
                  setAdding(true);
                  setSelected(null);
                }}
              >
                <Plus size={14} />
                Add asset
              </button>
            </>
          )}
        </aside>
        <main className="theater-main">
          <div className="scene-toolbar">
            <div>
              <h1>{world?.scenario.name ?? "Loading theater"}</h1>
              <span>
                {world?.terrain.name ?? "Local terrain pack"}{" "}
                <span className="subtle-separator">/</span>{" "}
                {world ? (world.terrain.widthMeters / 1000).toFixed(1) : "—"} km
                theater
              </span>
            </div>
            <div className="scene-tools">
              <button
                className={options.bathymetry ? "active" : ""}
                onClick={() => toggle("bathymetry")}
                title="Seabed cutaway (B). Hatched water marks unknown depths."
                aria-pressed={options.bathymetry}
              >
                <DomainIcon domain="subsurface" size={14} />
                <span>Subsurface</span>
              </button>
              <button
                className={`layers-trigger ${layersOpen ? "active" : ""}`}
                aria-expanded={layersOpen}
                onClick={() => setLayersOpen(!layersOpen)}
              >
                <Layers size={14} />
                <span>Layers</span>
              </button>
              <button
                className="center-camera-button"
                title="Release the asset anchor and center the whole theater (H)"
                aria-label="Center theater (H)"
                onClick={centerTheater}
              >
                <Expand size={15} />
                <span>Center theater</span>
              </button>
            </div>
          </div>
          <div className="scene-container">
            {terrain && world ? (
              <SceneView
                terrain={terrain}
                world={world}
                selected={selected}
                selectedPlace={selectedPlace}
                options={options}
                onSelect={onSelect}
                onActivate={focusAsset}
                onFollowChange={setFollowing}
                onPlaceSelect={selectPlace}
                onPlaceActivate={focusPlace}
                onReady={onReady}
                onStats={onStats}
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
            <div className="view-state">
              <span
                className={`simulation-state ${world?.running ? "running" : ""}`}
              >
                <span />
                {world?.running ? "RUNNING" : "PAUSED"}
              </span>
              <span>
                {options.bathymetry ? "SUBSURFACE VIEW" : "PERSPECTIVE VIEW"}
              </span>
              <span title="Horizontal and vertical distances use the same metre scale.">
                TRUE SCALE {RELIEF}:1
              </span>
            </div>
            <div className="map-compass">
              <Compass size={34} strokeWidth={1} />
              <span>N</span>
            </div>
            <div className="map-navigation">
              <button
                title="Zoom in (+)"
                aria-label="Zoom in"
                onClick={() => renderer.current?.zoom("in")}
              >
                <Plus size={16} />
              </button>
              <button
                title="Zoom out (-)"
                aria-label="Zoom out"
                onClick={() => renderer.current?.zoom("out")}
              >
                <Minus size={16} />
              </button>
              <span />
              <button
                title="Top-down view (T)"
                aria-label="Top-down view"
                onClick={() => renderer.current?.topDown()}
              >
                <Grid2X2 size={15} />
              </button>
              <button
                title={`Center ${cameraScope} (H)`}
                aria-label={`Center ${cameraScope}`}
                onClick={centerTheater}
              >
                <Maximize2 size={15} />
              </button>
            </div>
            {layersOpen && (
              <div className="layers-panel">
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
            )}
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
              {options.bathymetry && (
                <span title="No seabed coverage. Waterborne routes remain blocked.">
                  <i className="depth-unknown-swatch" />
                  Depth unknown
                </span>
              )}
            </div>
            <div
              className="terrain-credit"
              title={world?.terrain.verticalReference}
            >
              {world?.terrain.id === "taiwan-strait" && (
                <a
                  href="https://www.openstreetmap.org/copyright"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  © OpenStreetMap contributors · ODbL
                </a>
              )}
              <span>
                {world?.terrain.attributionShort ??
                  "Terrain © Kartverket / Mapzen"}
              </span>
              <span>
                {(
                  world?.terrain.landDetailSpacingMeters ??
                  world?.terrain.sampleSpacingMeters
                )?.toFixed(1) ?? "—"}{" "}
                m land · {world?.terrain.bathymetryResolutionMeters ?? "—"} m
                seabed
                {options.bathymetry && (
                  <span> · hatched water = depth unknown</span>
                )}
              </span>
            </div>
            {!selected && (
              <div className="inspect-hint">
                <Crosshair size={13} />
                <span>Click to inspect · Double-click to anchor & orbit</span>
              </div>
            )}
            {selected && asset && (
              <div
                className="selection-chip"
                style={
                  { "--team": TEAM_COLORS[asset.team] } as React.CSSProperties
                }
              >
                <DomainIcon domain={asset.domain} size={14} />
                <strong>{asset.name}</strong>
                <button onClick={focus}>
                  <Crosshair size={12} />
                  Focus <kbd>F</kbd>
                </button>
                {following && (
                  <button
                    onClick={centerTheater}
                    title="Release the asset anchor and center the theater (H)"
                  >
                    Center <kbd>H</kbd>
                  </button>
                )}
                <button
                  className="icon-button"
                  title="Clear selection"
                  onClick={clearSelection}
                >
                  <X size={12} />
                </button>
              </div>
            )}
          </div>
          <div className={`event-dock ${eventsOpen ? "expanded" : ""}`}>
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
        <aside className="inspector-panel" aria-label="Asset inspector">
          {adding && world ? (
            <AddAsset
              world={world}
              enabled={enabled}
              onClose={() => setAdding(false)}
              command={command}
            />
          ) : place && world ? (
            <PlaceInspector
              place={place}
              terrain={world.terrain}
              following={following}
              onFocus={focus}
              onFollow={toggleFollow}
              onClose={clearSelection}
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
            />
          ) : (
            <>
              <div className="inspector-title">
                <span>Scenario overview</span>
                <Settings2 size={14} />
              </div>
              <div className="scenario-overview">
                <div className="overview-icon">
                  <Mountain size={34} strokeWidth={1} />
                </div>
                <h2>{world?.scenario.name ?? "Northern Passage"}</h2>
                <p className="scenario-subtitle">
                  {world?.scenario.subtitle ??
                    "Lofoten · combined-domain exercise"}
                </p>
                <p>
                  {world?.scenario.description ??
                    "A shared 3D world for air, surface, underwater and ground assets."}
                </p>
                <div className="overview-domain-counts">
                  {DOMAINS.map((d) => (
                    <div key={d}>
                      <DomainIcon domain={d} size={15} />
                      <span>{DOMAIN_NAMES[d]}</span>
                      <strong>
                        {world?.assets.filter((a) => a.domain === d).length ??
                          "—"}
                      </strong>
                    </div>
                  ))}
                </div>
                <h3>Explore the exercise</h3>
                <p>
                  Select a unit on the terrain or in the order of battle.
                  Inspect its position, follow it in 3D, or change its route.
                </p>
                <button
                  disabled={!enabled}
                  className="accent-button"
                  onClick={() => {
                    setAdding(true);
                    setSelected(null);
                  }}
                >
                  <Plus size={14} />
                  Add an asset
                </button>
                <button onClick={() => setLibraryOpen(true)}>
                  <FolderOpen size={14} />
                  Browse scenarios
                </button>
                <div className="terrain-details">
                  <h3>Terrain pack</h3>
                  <dl className="data-list">
                    <div>
                      <dt>Region</dt>
                      <dd>{world?.terrain.name ?? "—"}</dd>
                    </div>
                    <div>
                      <dt>Source grid</dt>
                      <dd>
                        {world?.terrain.width.toLocaleString()} ×{" "}
                        {world?.terrain.height.toLocaleString()}
                      </dd>
                    </div>
                    <div>
                      <dt>Surface</dt>
                      <dd>
                        {world?.terrain.landDetailSpacingMeters
                          ? `${world.terrain.landSourceName ?? "Laser DTM"} · ${world.terrain.landDetailSpacingMeters.toFixed(2)} m detail`
                          : "Real elevation data"}
                      </dd>
                    </div>
                    <div>
                      <dt>Seabed</dt>
                      <dd>
                        {world?.terrain.bathymetryResolutionMeters ?? "—"} m
                        source grid ·{" "}
                        {world?.terrain.bathymetryCoveragePercent?.toFixed(1) ??
                          "—"}
                        % water coverage
                      </dd>
                    </div>
                    <div>
                      <dt>Gaps</dt>
                      <dd>Unknown · water routes blocked</dd>
                    </div>
                  </dl>
                  <p>{world?.terrain.verticalReference}</p>
                </div>
              </div>
            </>
          )}
        </aside>
      </div>
      <footer className="status-bar">
        <span className="engine-status">
          <span className={`link-dot ${connected && !stale ? "live" : ""}`} />
          {connected ? "RUST ENGINE" : "GATEWAY OFFLINE"}
          <span className="status-separator">/</span>50 Hz fixed step
        </span>
        <span className="footer-help">
          {following && (asset || place)
            ? `ANCHORED TO ${(asset || place)!.name}`
            : world?.running
              ? "RUNNING"
              : "PAUSED"}
        </span>
        <span>
          {fps} FPS <span className="status-separator">/</span>{" "}
          {world?.assets.length ?? 0} assets{" "}
          <span className="status-separator">/</span> Local ENU · metres
        </span>
      </footer>
      {helpOpen && (
        <div
          className="help-panel"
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
              <dt>Toggle labels</dt>
              <dd>
                <kbd>L</kbd>
              </dd>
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
            remains available. Terrain heights, depths and asset altitudes use
            the same metre scale as horizontal distances. Tactical symbols keep
            a readable screen size while zooming.
          </p>
        </div>
      )}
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
