import { CORE_ENTITIES } from './entities.core';
import { INTERACTIVE_ENTITIES } from './entities.interactive';
import { SATELLITE_ENTITIES } from './entities.satellite';

// Every entity the app uses, in one place. Both the app's DataSource
// (type-orm.config.ts) and the migration CLI's (data-source.ts) read this:
// autoLoadEntities is off, so a TypeOrmModule.forFeature entity that is missing
// here still boots, then fails its first query with EntityMetadataNotFoundError.
// entities.spec.ts checks every forFeature entity is listed.
// The list is kept in three files, one per ring (CORE-SPLIT S0), so that the core's entities can be registered without importing a satellite's;
// this file puts them together and is the only place that knows all three.
export const ENTITIES = [
  ...CORE_ENTITIES,
  ...INTERACTIVE_ENTITIES,
  ...SATELLITE_ENTITIES,
];
