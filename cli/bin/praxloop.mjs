#!/usr/bin/env node
import process from 'node:process';
import { runCli } from '../src/commands.mjs';

const major = Number.parseInt(process.versions.node.split('.')[0] || '0', 10);
if (Number.isFinite(major) && major < 22) {
  process.stderr.write(
    `Praxloop CLI requires Node.js >= 22.0.0 (detected ${process.versions.node}).\n`
  );
  process.exit(1);
}

const code = await runCli(process.argv.slice(2));
process.exitCode = code;
