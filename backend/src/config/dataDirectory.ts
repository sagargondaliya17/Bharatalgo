import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..','..');

export function getProjectRootDirectory():string{
  return projectRoot;
}

/**
 * Resolve the one application data root used by SQLite stores, caches,
 * sessions, uploads, and exports. ALGOTRADE_DATA_DIR may be absolute or
 * relative to the project root. With no setting, use the project-root data
 * folder so database selection is independent of the launch directory.
 */
export function getDataDirectory(...segments:string[]):string{
  const configured=process.env.ALGOTRADE_DATA_DIR?.trim();
  const root=configured
    ? path.isAbsolute(configured)?path.resolve(configured):path.resolve(projectRoot,configured)
    : path.resolve(projectRoot,'data');
  const resolved=path.resolve(root,...segments);
  fs.mkdirSync(resolved,{recursive:true});
  return resolved;
}

export function getDataFilePath(...segments:string[]):string{
  const filePath=path.resolve(getDataDirectory(),...segments);
  fs.mkdirSync(path.dirname(filePath),{recursive:true});
  return filePath;
}

export function getDataRoot():string{
  return getDataDirectory();
}
