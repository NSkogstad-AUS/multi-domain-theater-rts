# Theater

<!-- impeccable:product-schema 1 -->

## Platform
web

## Stack
Rust fixed-step world, content catalog, WebSocket gateway and recording/replay in one executable; React and TypeScript with Three.js. C++/Python theater implementations remain as references for parity testing. The original survey simulator remains as a separate tested example.

## Users
Nicolai is building an extensible multi-purpose military-style simulation. He needs to inspect assets, operate scenarios and add or remove content without rewriting the application.

## Product Purpose
Represent air, surface, underwater and ground assets in one interactive 3D coastal environment. Pause and advance the simulation independently of camera navigation. Make content and system extensions explicit and approachable.

## Capabilities and Constraints
- Detailed 3D terrain, selectable platforms, zoom/focus/follow and a position inspector.
- Global run/pause, fixed stepping, rate controls and multiple scenario definitions.
- Editable JSON platform types and scenarios, live add/remove and route editing, import/export and content reload.
- Real Lofoten land elevations and sourced Kartverket 50 m bathymetry, with explicit no-data gaps and retained provenance.
- National laser-DTM land tiles at approximately 3.55 m spacing, with adaptive close-up geometry and matching contours. The 14.2 m physics grid is separate from display detail.
- Tactical asset symbols at every zoom level; focus and follow use their physical positions without vehicle meshes.
- Motion is physics-based per domain (fixed-wing and rotary flight, displacement hulls and submarines, wheeled vehicles) with scenario wind, current and sea state. Sensor coverage is still a visual radius. New physical and behavioral systems can be registered in the engine.
- Local operation with no map API keys or terrain downloads at runtime.

## Brand Commitments
The user-supplied tactical reference is authoritative: grayscale terrain, charcoal water and UI, black void, bright shorelines, thin green/orange/blue asset annotations and dense monospaced data. Do not introduce green vegetation, teal scenery, a spacious dashboard shell or decorative metric cards.

## Evidence on Hand
User-supplied reference images in this conversation. Attributed local elevation data and metadata in content/terrains/lofoten/. Fictional exercise assets and platform parameters are explicitly labelled.

## Open Decisions
Additional terrain packs, more detailed vehicle physics, sensor models, scenario objectives, persistence and deployment are future decisions.
