import { resolveProjectGlobs, walkProjectFiles as walkProjectFilesGeneric } from '@pipe/protocol';

// A tracked project, or one side of a migration: a folder and the globs that pick its files (the defaults when it has none).
export interface WalkedTree {
  path: string;
  include?: string[];
  exclude?: string[];
}

// `.env` and `.env.*` (`.env.local`, `.env.production`, `.env.example`, …) at any depth. Dotfiles never match a wildcard include,
// so without these a project's environment files stayed on the machine, and the worker — which has no access to the real
// repository — worked without the settings the code reads. They travel like every other file: through the dictionary and the
// leak check. The way to keep one at home is the project's `exclude`, exactly as for any other file.
export const ENV_FILE_INCLUDE: readonly string[] = ['**/.env', '**/.env.*'];

// Even a custom `exclude` that forgot these must not pull a dependency's or a repository's own files in through the env patterns.
const ENV_ALWAYS_IGNORED: readonly string[] = ['**/node_modules/**', '**/.git/**'];

export async function walkProjectFiles(project: WalkedTree): Promise<string[]> {
  const { include, exclude } = resolveProjectGlobs(project);

  const [files, envFiles] = await Promise.all([
    walkProjectFilesGeneric(project.path, include, exclude),
    walkProjectFilesGeneric(project.path, [...ENV_FILE_INCLUDE], [...exclude, ...ENV_ALWAYS_IGNORED]),
  ]);

  return [...new Set([...files, ...envFiles])];
}
