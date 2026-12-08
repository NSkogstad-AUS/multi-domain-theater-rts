---
name: Theater
description: Achromatic 3D tactical theater with dense operational controls
colors:
  void: "#000000"
  panel: "#191919"
  control: "#252525"
  rule: "#323232"
  text: "#b9b9b9"
  muted: "#858585"
  coastline: "#e0e0e0"
  friendly: "#6799d5"
  hostile: "#e2523f"
  neutral: "#2cbb69"
typography:
  body:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "10px"
    fontWeight: 400
  measurement:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "9px"
    fontWeight: 400
  asset-title:
    fontFamily: "IBM Plex Mono, monospace"
    fontSize: "12px"
    fontWeight: 400
rounded:
  control: "1px"
spacing:
  micro: "4px"
  small: "8px"
  section: "12px"
components:
  button:
    backgroundColor: "{colors.control}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "4px 7px"
---

# Design System: Theater

## Overview

**Creative North Star: "The user's tactical reference"**

The supplied reference is the visual authority. The work surface is a black void around an oblique, charcoal grid with grayscale coastal relief. Thin colored symbols and altitude stems carry affiliation and asset identity. Dense monospaced controls frame the map without competing with it.

**Key Characteristics:**

- Achromatic terrain, ocean and interface chrome.
- Bright shorelines, restrained contours and a fine distance grid.
- Blue (friendly), red (hostile) and green (neutral) reserved for affiliation, on assets and facilities alike.
- Compact controls, narrow inspector and optional roster.

## Colors

### Appearance modes

The command bar's sun/moon control switches between light and dark mode. Start
with the system appearance until a choice is saved locally; keep that choice on
reload. Dark mode retains the reference palette. Light mode uses pale neutral
chrome, dark text, a light gray map surround and ocean, and darker affiliation
colors for readable annotations. Keep terrain shading, true elevations, weather
scales and tactical symbol shapes consistent across modes. Panels, popovers,
inputs, focus indicators and map overlays use the same theme roles.

Day-mode relief uses gray land and a mid-light seabed with directional hillshade
from a low northwest light, including the subsurface cutaway. Preserve visible
slope contrast after tone mapping instead of lifting the relief toward white.
Dark gray coastlines separate land and water; grid and interior contours remain
subdued. Minor land contours fade at regional scale. Roads and built-up areas
use translucent neutral ink in day mode, becoming quieter as the camera pulls
back. The ocean surface shares the terrain's logarithmic depth calculation so
surface and cutaway views remain distinct. Symbols use sharp vector
strokes, pale affiliation fills and opaque label backings, without blurred
shadows or glows. Their screen positions align to physical pixels in light mode.

Keep building roofs and walls opaque with depth writing in both themes so
dense neighborhoods retain crisp silhouettes and proper occlusion. Building
coverage comes from sourced footprints; missing heights are documented
estimates. Stream nearby detail with a byte budget rather than hiding whole
neighborhoods at a small tile-count cutoff. Flat streets and area fills retain
their quieter translucent treatment in light mode.

The scene remains neutral. Land shading comes from elevation, slope and neutral lighting; water is charcoal. White coastline outlines separate islands from sea. Affiliation colors identify friendly, opposing and neutral units across markers, routes and stems.

Interior contours blend into their surfaces: soft dark gray on land and subdued mid-gray over water, with low opacity and only a modest emphasis on major levels. Keep them secondary to relief, labels and units. Reserve bright linework for the coastline rather than seabed contours.

Terrain, seabed and asset altitudes use true 1:1 vertical scale. One scene unit equals one metre in every direction. Preserve source heights and slopes; do not exaggerate mountains for visual drama.

In the seabed cutaway, unknown survey coverage appears as restrained hatched water at sea level, labelled in the legend. Keep the physical seabed missing and routes blocked. Do not expose black voids as a shoreline treatment or invent depths to hide gaps. Land shading stays neutral gray, with restrained ridge highlights rather than inferred snow cover.

**The Achromatic Terrain Rule.** Do not reintroduce green vegetation, teal water or tinted terrain lighting. The user explicitly rejected those treatments.

## Typography

IBM Plex Mono carries operational labels and measurements with tabular numerals. The small masthead uses Inter. Preserve the reference's compact information density; avoid large dashboard headings or decorative numbers. Data labels remain sentence case where they describe controls; callsigns remain uppercase.

## Layout

The terrain is the dominant work area. One command bar carries everything global: scenario on the left, transport and the single clock (elapsed T+ and exercise Zulu time) in the centre, assets, layers, connection and help on the right. View tools (zoom, seabed cutaway, top-down, center) sit on the map toolbar. Run state and any camera anchor show at the top left of the map. The lower event strip is the only bottom row and can expand without replacing the map. The roster is collapsed by default; a narrow right inspector exposes the selection in collapsible sections. Display layers are grouped as Labels, Map, Facilities, Planning and Assets. Narrow layouts use temporary side panels while keeping map navigation available.

## Elevation & Depth

The ocean surface, seabed and mapped harbour water share one display-referred
grayscale palette with one base tone across the entire sea in each theme.
Depth must not change that base tone. Use subdued slope lighting, true-scale
geometry, contours and metre labels to show bathymetry. Terrain applies the sea
palette after tone mapping so it agrees with the custom water shader. The
legend explains the units and source. Derived NOAA isolines include 10–200 m
intervals for the Taiwan Strait. Long 50 and
100 m lines remain visible regionally; short loops and minor contours appear
on approach. Bounded, collision-spaced labels state metres below sea level.
Keep real geometry at 1:1 and identify the source and native grid spacing in
the depth legend. No fabricated terrain or depths may be added.

Use flat panels separated by single gray rules. Popovers alone have a soft offset shadow. The 3D scene provides depth through geometry and lighting. Camera transitions use a short ease-out and remain interruptible.

## Shapes

Controls are compact rectangles with nearly square corners. Map annotations are thin outline symbols in MIL-STD-2525D / APP-6D style: frame shape gives affiliation (friendly rectangle, circle or dome; hostile diamond; neutral square) and battle dimension (air frames open below, subsurface open above); a bar on top marks a fixed installation. The legend shows the frames, not colour dots, and the roster and inspector reuse the map symbol. The circular grid boundary and subtle lower rim distinguish the theater from its black surroundings. Position the lower rim 50 m below the minimum source elevation so it stays beneath the seabed when terrain packs change.

## Components

Buttons retain conventional native action language and visible disabled/focus states. The inspector uses paired label/value rows and compact route entries. Tactical asset symbols stay clickable at every zoom level, including when names are hidden. Focus and follow move the camera to their physical positions; vehicle meshes are absent.

Ground road orders use a simple destination arrow at regional scales. Once
streets are readable (12 m per screen pixel), show the actual mapped route and
ordered waypoint markers instead. Keep it visible until zooming out past 18 m
per pixel. Patrol arrows target the next stop. This switch changes presentation
only; road guidance continues at every zoom level and in both color themes.

## Do's and Don'ts

- Do keep the terrain and shell grayscale.
- Do preserve clear unit selection, focus, pause and scenario controls.
- Do preserve sourced bathymetric detail and disclose its native resolution, datum and no-data gaps. Never fill gaps with invented seabed.
- Don't add green or teal scenery, spacious metric-card layouts or ornamental effects.
- Don't imply the displayed coverage circle represents actual detection.
