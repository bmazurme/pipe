// The module map of bridge's backend (CORE-SPLIT S0): which ring every feature module belongs to.
//
//   core        — sign-in, the parcel relay, Worker jobs, alerts: what must keep answering when everything else is down.
//   interactive — a person's own path that still depends on the core (today only `chat`; where it finally lives is decision D2).
//   satellite   — every other feature: background work and pages that call the core, never the other way round.
//
// The rule (module-map.spec.ts): a module may import only from its own ring or a lower one. An import that points UP is a known
// exception listed in KNOWN_UPWARD_IMPORTS and nowhere else; the list can only shrink — a new one fails the test, and so does a fixed one
// that is still listed. Nothing here changes how the app runs: a later stage (BRIDGE_ROLE) will build a process from a ring.
export type Ring = 'core' | 'interactive' | 'satellite';

export const RING_ORDER: Record<Ring, number> = {
  core: 0,
  interactive: 1,
  satellite: 2,
};

// Every directory of src/ that holds a feature module. A new module without a line here fails the test: choosing its ring is part of adding it.
export const MODULE_RINGS: Record<string, Ring> = {
  // core
  'alert-relay': 'core', // the relay of infrastructure alerts (notify-telegram) — decision D4: alarms must not depend on the satellites
  auth: 'core',
  leader: 'core',
  logs: 'core',
  oauth: 'core',
  purge: 'core',
  questions: 'core',
  context: 'core',
  secrets: 'core',
  security: 'core',
  storage: 'core',
  telegram: 'core', // sending alerts and the delivery outbox; the command poller lives in `loop` (decision D3)
  // bridge's own way to Telegram/GitHub (decision D4): it publishes its proxy IN THIS PROCESS (common/tunnel-proxy.ts) for `telegram`'s sending
  tunnel: 'core',
  uploads: 'core',
  users: 'core',
  vpn: 'core', // Worker's way out to the network: worker/ calls it directly
  worker: 'core',
  // interactive (decision D2: stays here until it is decided where chat lives)
  chat: 'interactive',
  // satellite
  boards: 'satellite', // decision D4: the fleet's reports and decisions; its alert relay is the core's `alert-relay`
  channels: 'satellite',
  dashboard: 'satellite',
  'external-heartbeat': 'satellite',
  facts: 'satellite',
  habr: 'satellite',
  improve: 'satellite',
  inbox: 'satellite',
  lab: 'satellite',
  links: 'satellite',
  loop: 'satellite',
  pools: 'satellite',
  promo: 'satellite',
  'reports-release': 'satellite',
  'reports-settings': 'satellite',
  rotation: 'satellite',
  router: 'satellite',
  tasks: 'satellite',
  time: 'satellite',
  usage: 'satellite',
  vector: 'satellite',
};

// Directories of src/ that are not feature modules: code any ring may use. They must not import a feature module (the test checks), except
// the files named in COMPOSITION_FILES.
export const SHARED_DIRS: readonly string[] = [
  'common',
  'config',
  'crypto',
  'migrations',
  'module-map', // this map and its scanner
  'scripts',
  'types',
];

// Files that exist to put the modules together, so they know all of them: the root of src/ (app.module.ts, main.ts, data-source.ts …) is
// exempt as a whole, and so are these two.
export const COMPOSITION_FILES: readonly string[] = [
  'config/entities.ts',
  'config/type-orm.config.ts',
  'scripts/seed-e2e-user.ts', // a CLI that boots the app's modules by hand
];

// A file that sits in a shared directory but belongs to one ring: the entity lists (see config/entities.ts) are checked as that ring's code.
export const FILE_RING_OVERRIDES: Record<string, Ring> = {
  'config/entities.core.ts': 'core',
  'config/entities.interactive.ts': 'interactive',
  'config/entities.satellite.ts': 'satellite',
};

// "importer -> imported" pairs (module names) where a lower ring imports a higher one. Fixing one means deleting its line here.
export const KNOWN_UPWARD_IMPORTS: readonly string[] = [
  // chat's «fix a PR» card and its board-related answers call into improve/boards; to be inverted (a satellite registers its card with chat)
  // before chat can join the core.
  'chat -> boards',
  'chat -> improve',
];
