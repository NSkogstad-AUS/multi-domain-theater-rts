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

Use flat panels separated by single gray rules. Popovers alone have a soft offset shadow. The 3D scene provides depth through geometry and lighting. Camera transitions use a short ease-out and remain interruptible.

## Shapes

Controls are compact rectangles with nearly square corners. Map annotations are thin outline symbols in MIL-STD-2525D / APP-6D style: frame shape gives affiliation (friendly rectangle, circle or dome; hostile diamond; neutral square) and battle dimension (air frames open below, subsurface open above); a bar on top marks a fixed installation. The legend shows the frames, not colour dots, and the roster and inspector reuse the map symbol. The circular grid boundary and subtle lower rim distinguish the theater from its black surroundings. Position the lower rim 50 m below the minimum source elevation so it stays beneath the seabed when terrain packs change.

## Components

Buttons retain conventional native action language and visible disabled/focus states. The inspector uses paired label/value rows and compact route entries. Tactical asset symbols stay clickable at every zoom level, including when names are hidden. Focus and follow move the camera to their physical positions; vehicle meshes are absent.

## Do's and Don'ts

- Do keep the terrain and shell grayscale.
- Do preserve clear unit selection, focus, pause and scenario controls.
- Do preserve sourced bathymetric detail and disclose its native resolution, datum and no-data gaps. Never fill gaps with invented seabed.
- Don't add green or teal scenery, spacious metric-card layouts or ornamental effects.
- Don't imply the displayed coverage circle represents actual detection.
