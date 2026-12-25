/** The names a film may use in `font-family`: the family inside each font file, not the file's name. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function fontFamilies(folder: string): string[] {
  const names = readdirSync(folder).filter((f) => /\.(ttf|otf)$/i.test(f)).flatMap((f) => familyOf(readFileSync(join(folder, f))) ?? []);
  return [...new Set(names)].sort();
}

/** The typographic family (name 16) of a TrueType or OpenType file, or its family (name 1). */
export function familyOf(font: Buffer): string | null {
  try {
    for (let i = 0; i < font.readUInt16BE(4); i++) {
      const entry = 12 + i * 16;
      if (font.toString("latin1", entry, entry + 4) !== "name") continue;
      const table = font.readUInt32BE(entry + 8);
      const strings = table + font.readUInt16BE(table + 4);
      const found = new Map<number, string>();
      for (let n = 0; n < font.readUInt16BE(table + 2); n++) {
        const at = table + 6 + n * 12;
        const [platform, id] = [font.readUInt16BE(at), font.readUInt16BE(at + 6)];
        if ((id !== 1 && id !== 16) || found.has(id)) continue;
        const start = strings + font.readUInt16BE(at + 10);
        const bytes = font.subarray(start, start + font.readUInt16BE(at + 8));
        // Macintosh names are one byte a letter; the others, UTF-16.
        found.set(id, platform === 1 ? bytes.toString("latin1") : Buffer.from(bytes).swap16().toString("utf16le"));
      }
      return found.get(16) ?? found.get(1) ?? null;
    }
  } catch {
    // Not a font, or a cut one: the engine says so when it reads it.
  }
  return null;
}
