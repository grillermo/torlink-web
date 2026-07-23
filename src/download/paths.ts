import path from "node:path";

export interface DownloadPaths {
  rootPath?: string;
  filePaths?: string[];
}

function pathApi(baseDir: string): typeof path.posix {
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(baseDir) ? path.win32 : path.posix;
}

export function resolveDownloadPaths(
  baseDir: string,
  relativeFilePaths: readonly string[],
): DownloadPaths {
  if (relativeFilePaths.length === 0) return {};
  const api = pathApi(baseDir);
  const filePaths = relativeFilePaths.map((file) => api.resolve(baseDir, file));
  if (filePaths.length === 1) return { rootPath: filePaths[0], filePaths };

  const top = relativeFilePaths.map((file) => api.normalize(file).split(api.sep)[0]);
  const commonTop = top[0] && top.every((part) => part === top[0]) ? top[0] : null;
  return {
    rootPath: commonTop ? api.resolve(baseDir, commonTop) : api.resolve(baseDir),
    filePaths,
  };
}
