// Writes content/terrains/taiwan-strait/sites.json: the fixed radar and
// missile sites the engine fights with, from the same rules the console
// draws (friendlyRadarEnvelope for Taiwan's mapped stations, threat() for
// hostile sites). Run after changing places.json, radar-sites.json or
// threats.json: `node tooling/build-sites.mjs`. tests/sites.test.mjs checks
// the file is current.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const pack = new URL("../../content/terrains/taiwan-strait/", import.meta.url);
const SOURCE = `
export { decodeRegionalPlaces, affiliation } from "./src/simulation/RegionalPlaces";
export { applyRadarReferences } from "./src/simulation/RadarReferences";
export { friendlyRadarEnvelope } from "./src/scene/FriendlyRadarRings";
export { threat } from "./src/scene/MilSymbol";
`;
// ponytail: one planning profile per missile class; per-system speed and Pk
// belong in threats.json once the console shows them.
const WEAPONS = {
  sam: { speed: 1200, pk: 0.7, rounds: 8 },
  "anti-ship": { speed: 300, pk: 0.5, rounds: 6 },
};

async function rules() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { outputFiles } = await build({
    stdin: { contents: SOURCE, resolveDir: root, loader: "ts" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    plugins: [
      {
        name: "three",
        setup(b) {
          b.onResolve({ filter: /^three$/ }, () => ({
            path: import.meta.resolve("three"),
            external: true,
          }));
        },
      },
    ],
    logLevel: "silent",
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
  );
}

export async function buildSites() {
  const r = await rules();
  const json = async (name) =>
    JSON.parse(await readFile(new URL(name, pack), "utf8"));
  const places = r.applyRadarReferences(
    r.decodeRegionalPlaces(await json("places.json")),
    await json("radar-sites.json"),
  );
  const catalogue = await json("threats.json");
  const sites = [];
  const position = (p) => [
    Math.round(p.position[0]),
    Math.round(p.position[1]),
  ];
  for (const p of places) {
    if (p.kind !== "military-site") continue;
    const side = r.affiliation(p);
    if (side === "friend") {
      const radar = r.friendlyRadarEnvelope(p);
      if (radar)
        sites.push({
          id: p.id,
          name: p.name,
          team: "blue",
          position: position(p),
          radar: radar.range,
        });
    } else if (side === "hostile") {
      // Range caps against the horizon happen in the engine, per target.
      const t = r.threat(p, 1e9, catalogue);
      if (!t) continue;
      const site = {
        id: p.id,
        name: p.name,
        team: "red",
        position: position(p),
        radar: 0,
      };
      if (t.kind === "radar") site.radar = t.system.range;
      else {
        const kind = /surface-to-air|SAM/i.test(t.system.role)
          ? "sam"
          : "anti-ship";
        site.weapon = {
          name: t.system.name,
          kind,
          range: t.system.range,
          ...WEAPONS[kind],
        };
      }
      sites.push(site);
    }
  }
  return `${JSON.stringify({ version: 1, sites })}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = await buildSites();
  await writeFile(new URL("sites.json", pack), text);
  console.log(`sites.json: ${JSON.parse(text).sites.length} sites`);
}
