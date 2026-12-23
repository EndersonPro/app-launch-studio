import type { E2EConfig } from 'e2e';
import { mobile } from '@e2e-dev/mobile';

/**
 * Demo tests: they walk through the app for the camera. No model, no gateway, no account.
 * capture.ts runs them and says which simulator and app (from app.yaml).
 */
export default {
  projectId: 'app-launch-demo',
  tests: 'tests/**/*.e2e.ts',
  targets: [
    {
      name: 'ios',
      // The app's own screen only: the film draws its own touches.
      engine: mobile({ platform: 'ios', device: process.env.SIMULATOR_UDID, videoTouches: false }),
      app: { bundleId: process.env.APP_BUNDLE_ID ?? '' },
    },
  ],
  workers: 1,
  retries: 0,
  timeout: 300_000,
  // film.ts records the part that matters; the runner's own video would block it.
  video: 'off',
  trace: 'off',
  cache: 'off',
  reporters: ['list'],
} satisfies E2EConfig;
