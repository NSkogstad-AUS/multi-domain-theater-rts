import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

// Copy the runtime pack, keeping import sources in the authoring workspace.
export function copyRuntimeContent(source, destination) {
  for (const name of ["assets", "scenarios"])
    cpSync(join(source, name), join(destination, name), {
      recursive: true,
      filter: (path) => statSync(path).isDirectory() || path.endsWith(".json"),
    });
  for (const entry of readdirSync(join(source, "terrains"), {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory()) continue;
    const from = join(source, "terrains", entry.name);
    const to = join(destination, "terrains", entry.name);
    const metadata = JSON.parse(
      readFileSync(join(from, "metadata.json"), "utf8"),
    );
    if (metadata.heightfield !== `/terrains/${entry.name}/elevation.f32`)
      throw new Error(`Unsupported runtime heightfield for ${entry.name}`);
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from))
      if (
        name === "elevation.f32" ||
        name === "ATTRIBUTION.md" ||
        name.endsWith(".json")
      )
        cpSync(join(from, name), join(to, name));
    if (existsSync(join(from, "land-source/receipt.json"))) {
      mkdirSync(join(to, "land-source"), { recursive: true });
      cpSync(
        join(from, "land-source/receipt.json"),
        join(to, "land-source/receipt.json"),
      );
    }
    const structures = join(from, "structures");
    if (existsSync(join(structures, "manifest.json"))) {
      const manifest = JSON.parse(
        readFileSync(join(structures, "manifest.json"), "utf8"),
      );
      const files = [
        manifest.overview,
        ...(manifest.overviews ?? []),
        ...manifest.tiles,
      ]
        .filter(Boolean)
        .map((entry) => entry.file);
      if (!files.every((file) => /^[a-f0-9]{16}\.bin(?:\.gz)?$/.test(file)))
        throw new Error(`Unsupported mapped structure path for ${entry.name}`);
      mkdirSync(join(to, "structures"), { recursive: true });
      for (const file of new Set([
        "manifest.json",
        "sources.json",
        "ATTRIBUTION.md",
        ...files,
      ]))
        cpSync(join(structures, file), join(to, "structures", file));
      if (existsSync(join(structures, "sites.json")))
        cpSync(
          join(structures, "sites.json"),
          join(to, "structures/sites.json"),
        );
    }
    if (metadata.detailManifest) {
      if (
        metadata.detailManifest !==
          `/terrains/${entry.name}/detail/manifest.json` ||
        !/^[a-f0-9]{16}$/.test(metadata.detailRevision)
      )
        throw new Error(`Unsupported runtime detail pack for ${entry.name}`);
      mkdirSync(join(to, "detail"), { recursive: true });
      cpSync(
        join(from, "detail/manifest.json"),
        join(to, "detail/manifest.json"),
      );
      cpSync(
        join(from, "detail", metadata.detailRevision),
        join(to, "detail", metadata.detailRevision),
        {
          recursive: true,
          filter: (path) =>
            statSync(path).isDirectory() || path.endsWith(".h16.gz"),
        },
      );
    }
  }
}
