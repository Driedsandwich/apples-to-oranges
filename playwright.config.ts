import { defineConfig } from '@playwright/test';

const executablePath = process.env.APPLES_TO_ORANGES_CHROMIUM;
const projectPath = '/apples-to-oranges/';
const baseURL = `http://127.0.0.1:46379${projectPath}`;

export default defineConfig({
  testDir: '.',
  testMatch: ['e2e/*.spec.ts', 'video/*.spec.ts'],
  workers: 1,
  use: {
    baseURL,
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1,
    launchOptions: { executablePath, ignoreDefaultArgs: ['--hide-scrollbars'] },
  },
  webServer: {
    command: `npm run preview -- --host 127.0.0.1 --port 46379 --strictPort --base ${projectPath}`,
    url: baseURL,
    reuseExistingServer: false,
  },
});
