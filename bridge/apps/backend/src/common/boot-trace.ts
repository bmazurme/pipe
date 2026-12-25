import { bootTrace } from './runtime-metrics';

// The FIRST import of main.ts: it runs before the other imports load, so a boot that hangs while loading modules still
// leaves «node started» in the log (a backend that printed nothing for 150 s on 2026-12-25 could not say where it was).
bootTrace('node started, loading modules');
