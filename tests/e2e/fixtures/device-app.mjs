import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp } from '../../driver/session.ts';
import { launch } from '../harness.mjs';

export function launchDevice(work, env, launcher = launchApp, platform = process.platform) {
  // On a remote Windows desktop a hidden Chromium surface can stop painting.
  // The click then hits the iframe instead of reaching the text inside it.
  // Use software compositing for this test window only. The model still uses Vulkan.
  if (platform !== 'win32') return launch(work, env, {}, launcher);
  const preload = join(work, 'compositor.cjs');
  writeFileSync(preload, "require('electron').app.disableHardwareAcceleration();\n");
  return launch(work, env, {}, (opts) => launcher({ ...opts, preload }));
}
