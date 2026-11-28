#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "@commander-js/extra-typings";
import { z } from "zod";
import { tilestats } from "./tilestats.ts";

const { version } = z
  .object({ version: z.string() })
  .parse(JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")));

async function write(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(text, (error) => {
      if (error) {
        reject(error);
      }
      else {
        resolve();
      }
    });
  });
}

const program = new Command()
  .name("tilestats")
  .description("Per-layer statistics (vectorstats) of a vector tile archive, as JSON on stdout")
  .version(version)
  .argument("<archive>", "a .pmtiles or .mbtiles archive")
  .showHelpAfterError("(run tilestats --help for usage)")
  .action(async (archive) => {
    await write(`${JSON.stringify(await tilestats(archive))}\n`);
  });

try {
  await program.parseAsync();
}
catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
