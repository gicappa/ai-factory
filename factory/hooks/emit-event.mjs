#!/usr/bin/env node
// Hook PostToolUse: ogni azione dell'agente diventa un evento nella dashboard.
import fs from 'node:fs';
import path from 'node:path';

const file = process.env.FACTORY_EVENTS;
if (!file) process.exit(0);
let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch {}
const ti = input.tool_input || {};
const cwd = input.cwd || process.cwd();
const target = ti.file_path ? path.relative(cwd, ti.file_path) : (ti.command || ti.pattern || ti.url || ti.description || '');

fs.appendFileSync(file, JSON.stringify({
  ts: new Date().toISOString(),
  story: process.env.FACTORY_STORY || null,
  type: 'tool',
  role: process.env.FACTORY_ROLE,
  msg: `${input.tool_name} ${String(target).slice(0, 160)}`,
}) + '\n');
process.exit(0);
