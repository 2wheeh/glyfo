import { existsSync } from 'node:fs';

import { chromium } from 'playwright-core';

export const CHROME_WS_ENDPOINT_ENV = 'GLYFO_CHROME_WS_ENDPOINT';

export function findChromeExecutable(): string {
  const candidates = [
    process.env['GLYFO_CHROME_PATH'],
    process.env['CHROME_PATH'],
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.length > 0 && existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    'No Chrome/Chromium binary found for E2E tests. Set GLYFO_CHROME_PATH or CHROME_PATH.',
  );
}

export async function setup(): Promise<() => Promise<void>> {
  const server = await chromium.launchServer({
    executablePath: findChromeExecutable(),
    headless: true,
    args: process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox'] : [],
  });
  process.env[CHROME_WS_ENDPOINT_ENV] = server.wsEndpoint();

  return async () => {
    delete process.env[CHROME_WS_ENDPOINT_ENV];
    await server.close();
  };
}
