/** Writes a JSON document to stdout and waits until it is flushed (safe to exit right after). */
export async function printJson(value: unknown): Promise<void> {
  await Bun.write(Bun.stdout, `${JSON.stringify(value, null, 2)}\n`);
}

/** Prints JSON, then exits with `code` once the output is flushed. */
export async function finish(value: unknown, code: number): Promise<never> {
  await printJson(value);
  process.exit(code);
}
