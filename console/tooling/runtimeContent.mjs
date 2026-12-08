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
        /^roads-\d+\.bin$/.test(name) ||
        name === "ATTRIBUTION.md" ||
        name.endsWith(".json")
      )
        cpSync(join(from, name), join(to, name));
    // Satellite packs are offline runtime data. Keep cached full-disk source
    // chunks and unrelated image directories out of the web bundle.
    for (const pack of readdirSync(from, { withFileTypes: true })) {
      if (!pack.isDirectory() || !/^clouds-[a-zA-Z0-9-]+$/.test(pack.name))
        continue;
      const cloudRoot = join(from, pack.name);
      const manifestPath = join(cloudRoot, "manifest.json");
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (
        !Array.isArray(manifest.frames) ||
        !manifest.frames.every((frame) => /^\d{8}T\d{4}\.png$/.test(frame.file))
      )
        throw new Error(`Unsupported satellite cloud path for ${entry.name}`);
      const cloudOutput = join(to, pack.name);
      mkdirSync(cloudOutput, { recursive: true });
      cpSync(manifestPath, join(cloudOutput, "manifest.json"));
      for (const { file } of manifest.frames)
        cpSync(join(cloudRoot, file), join(cloudOutput, file));
    }
    if (existsSync(join(from, "land-source/receipt.json"))) {
      mkdirSync(join(to, "land-source"), { recursive: true });
      cpSync(
        join(from, "land-source/receipt.json"),
        join(to, "land-source/receipt.json"),
      );
    }
    for (const layer of ["structures", "buildings"]) {
      const structures = join(from, layer);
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
          throw new Error(
            `Unsupported mapped structure path for ${entry.name}`,
          );
        mkdirSync(join(to, layer), { recursive: true });
        for (const file of new Set([
          "manifest.json",
          "sources.json",
          "ATTRIBUTION.md",
          ...files,
        ]))
          cpSync(join(structures, file), join(to, layer, file));
        if (existsSync(join(structures, "sites.json")))
          cpSync(join(structures, "sites.json"), join(to, layer, "sites.json"));
      }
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
