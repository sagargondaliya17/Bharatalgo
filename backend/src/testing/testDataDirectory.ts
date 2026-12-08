import path from 'node:path';

/** Keep store tests isolated now that production data paths no longer follow cwd. */
export function isolateTestDataDirectory(directory: string): () => void {
  const previous = process.env.ALGOTRADE_DATA_DIR;
  process.env.ALGOTRADE_DATA_DIR = path.join(directory, 'data');
  return () => {
    if (previous === undefined) delete process.env.ALGOTRADE_DATA_DIR;
    else process.env.ALGOTRADE_DATA_DIR = previous;
  };
}
