import { useCallback, useEffect, useRef, useState } from "react";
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
import { DomainIcon } from "./DomainIcon";
import { AssetInspector } from "./AssetInspector";
import { AddAsset } from "./AddAsset";

export function App() {
  const { world, connected, stale, error, setError, command } = useWorld();
  const { terrain, error: terrainError } = useTerrain(world?.terrain);
  const [selected, setSelected] = useState<string | null>(null),
    [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Domain | "all">("all");
  const [options, setOptions] = useState<ViewOptions>({
    labels: true,
    grid: true,
    contours: true,
    routes: false,
    bathymetry: false,
    coverage: false,
    domains: { air: true, surface: true, subsurface: true, ground: true },
  });
  const [layersOpen, setLayersOpen] = useState(false),
    [libraryOpen, setLibraryOpen] = useState(false),
    [adding, setAdding] = useState(false),
    [helpOpen, setHelpOpen] = useState(false);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [fps, setFps] = useState(0),
    [following, setFollowing] = useState(false),
    [eventsOpen, setEventsOpen] = useState(false),
    [sceneError, setSceneError] = useState("");
  const renderer = useRef<TheaterRenderer | null>(null),
    file = useRef<HTMLInputElement>(null);
  const asset = world?.assets.find((a) => a.id === selected) ?? null;
  const enabled = connected && !stale && !!world && !world.replay;
  const onReady = useCallback((instance: TheaterRenderer | null) => {
    renderer.current = instance;
  }, []);
  const onStats = useCallback((n: number) => {
    setFps(n);
    setFollowing(renderer.current?.isFollowing() ?? false);
  }, []);
  const onSelect = useCallback((id: string) => {
    setSelected(id);
    setAdding(false);
    setFollowing(false);
  }, []);
  const focus = () => {
    if (!asset) return;
    if (asset.domain === "subsurface")
      setOptions((o) => ({ ...o, bathymetry: true }));
    renderer.current?.focus(asset.id);
    setFollowing(false);
  };
  const toggleFollow = () => {
    if (!asset) return;
    if (asset.domain === "subsurface")
      setOptions((o) => ({ ...o, bathymetry: true }));
    renderer.current?.setFollow(!following);
    setFollowing(!following);
  };
  const toggle = (
    key: "labels" | "grid" | "contours" | "routes" | "bathymetry" | "coverage",
  ) => setOptions((o) => ({ ...o, [key]: !o[key] }));
  useEffect(() => {
    if (selected && !world?.assets.some((a) => a.id === selected))
      setSelected(null);
  }, [world?.run_id, world?.assets.length]);
  useEffect(() => {
    if (world?.assets.length) setSelected(world.assets[0].id);
  }, [world?.run_id]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        (e.target as HTMLElement)?.matches("input,textarea,select,button") ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      if (e.code === "Space") {
        e.preventDefault();
        if (enabled) command(world?.running ? "pause" : "play");
      }
      if (e.key.toLowerCase() === "f") focus();
      if (e.key.toLowerCase() === "h") renderer.current?.overview();
      if (e.key.toLowerCase() === "l") toggle("labels");
      if (e.key === "Escape") {
        setSelected(null);
        setAdding(false);
        setLayersOpen(false);
        setHelpOpen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled, world?.running, asset?.id, following]);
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
    world?.assets.filter(
      (a) =>
        (filter === "all" || a.domain === filter) &&
        `${a.name} ${a.id} ${world.definitions[a.type].name}`
          .toLowerCase()
          .includes(query.toLowerCase()),
    ) ?? [];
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
      className={`app ${asset || adding ? "has-inspector" : ""} ${rosterOpen || libraryOpen ? "" : "roster-collapsed"}`}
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
            className="icon-button"
            title="Controls and shortcuts"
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
            title="Advance one simulated second"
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
            title="Toggle asset roster"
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
                  aria-label="Find an asset"
                  placeholder="Find callsign or platform…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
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
                            key={a.id}
                          >
                            <button
                              className="unit-main"
                              aria-pressed={selected === a.id}
                              onClick={() => onSelect(a.id)}
                              onDoubleClick={() => {
                                onSelect(a.id);
                                if (a.domain === "subsurface")
                                  setOptions((o) => ({
                                    ...o,
                                    bathymetry: true,
                                  }));
                                renderer.current?.focus(a.id);
                              }}
                            >
                              <span
                                className="unit-symbol"
                                style={{ color: TEAM_COLORS[a.team] }}
                              >
                                <DomainIcon domain={domain} />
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
                              onClick={() => {
                                onSelect(a.id);
                                if (a.domain === "subsurface")
                                  setOptions((o) => ({
                                    ...o,
                                    bathymetry: true,
                                  }));
                                renderer.current?.focus(a.id);
                              }}
                            >
                              <Crosshair size={13} />
                            </button>
                          </div>
                        ))}
                      </section>
                    );
                  },
                )}
                {!shown.length && (
                  <div className="empty-list">
                    {world
                      ? "No assets match your search."
                      : "Connecting to the simulation engine…"}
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
                title="Show the seabed through the water. Hatched water marks unknown depths."
              >
                <DomainIcon domain="subsurface" size={14} />
                <span>Subsurface</span>
              </button>
              <button
                className={layersOpen ? "active" : ""}
                onClick={() => setLayersOpen(!layersOpen)}
              >
                <Layers size={14} />
                <span>Layers</span>
              </button>
              <button
                className="icon-button"
                title="Fit entire theater (H)"
                onClick={() => renderer.current?.overview()}
              >
                <Expand size={15} />
              </button>
            </div>
          </div>
          <div className="scene-container">
            {terrain && world ? (
              <SceneView
                terrain={terrain}
                world={world}
                selected={selected}
                options={options}
                onSelect={onSelect}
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
                    : "Start the C++ theater gateway to load the exercise."}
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
                title="Zoom in"
                aria-label="Zoom in"
                onClick={() => renderer.current?.zoom("in")}
              >
                <Plus size={16} />
              </button>
              <button
                title="Zoom out"
                aria-label="Zoom out"
                onClick={() => renderer.current?.zoom("out")}
              >
                <Minus size={16} />
              </button>
              <span />
              <button
                title="Top-down view"
                aria-label="Top-down view"
                onClick={() => renderer.current?.topDown()}
              >
                <Grid2X2 size={15} />
              </button>
              <button
                title="Fit theater"
                aria-label="Fit theater"
                onClick={() => renderer.current?.overview()}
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
                    ["labels", "Asset & place labels", Eye],
                    ["grid", "Distance grid", Grid2X2],
                    ["contours", "Elevation contours", Mountain],
                    ["routes", "All patrol routes", Route],
                    ["bathymetry", "Seabed cutaway", Layers],
                    ["coverage", "Selected coverage radius", Target],
                  ] as const
                ).map(([key, label, Icon]) => (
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
                <div className="layer-separator" />
                {DOMAINS.map((d) => (
                  <label key={d}>
                    <DomainIcon domain={d} size={13} />
                    <span>{DOMAIN_NAMES[d]} assets</span>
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
              </div>
            )}
            <div className="map-legend">
              <span>
                <i className="team-dot blue" />
                Friendly
              </span>
              <span>
                <i className="team-dot red" />
                Opposing
              </span>
              <span>
                <i className="team-dot neutral" />
                Neutral
              </span>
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
                <span>Click an asset to inspect · Double-click to focus</span>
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
                <button
                  className="icon-button"
                  title="Clear selection"
                  onClick={() => setSelected(null)}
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
          ) : asset && world ? (
            <AssetInspector
              asset={asset}
              world={world}
              enabled={enabled}
              following={following}
              onFocus={focus}
              onFollow={toggleFollow}
              onClose={() => setSelected(null)}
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
                          ? `Laser DTM · ${world.terrain.landDetailSpacingMeters.toFixed(2)} m detail`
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
          {connected ? "C++ ENGINE" : "GATEWAY OFFLINE"}
          <span className="status-separator">/</span>50 Hz fixed step
        </span>
        <span className="footer-help">
          {world?.running ? "RUNNING" : "PAUSED"}
        </span>
        <span>
          {fps} FPS <span className="status-separator">/</span>{" "}
          {world?.assets.length ?? 0} assets{" "}
          <span className="status-separator">/</span> Local ENU · metres
        </span>
      </footer>
      {helpOpen && (
        <div className="help-panel">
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
              <dt>Focus asset</dt>
              <dd>
                Double-click or <kbd>F</kbd>
              </dd>
            </div>
            <div>
              <dt>Fit theater</dt>
              <dd>
                <kbd>H</kbd>
              </dd>
            </div>
            <div>
              <dt>Run / pause</dt>
              <dd>
                <kbd>Space</kbd>
              </dd>
            </div>
            <div>
              <dt>Toggle labels</dt>
              <dd>
                <kbd>L</kbd>
              </dd>
            </div>
            <div>
              <dt>Clear selection</dt>
              <dd>
                <kbd>Esc</kbd>
              </dd>
            </div>
          </dl>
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
