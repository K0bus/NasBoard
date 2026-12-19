import { statfs } from 'node:fs/promises';

export interface DiskUsage {
  total: number;
  used: number;
  /** Space available to this process (excludes blocks reserved for root). */
  free: number;
}

/** Usage of the filesystem holding `path`. Unraid's shfs reports the whole array. */
export async function diskUsage(path: string): Promise<DiskUsage> {
  const s = await statfs(path, { bigint: true });
  const bytes = (blocks: bigint) => Number(blocks * s.bsize);
  return {
    total: bytes(s.blocks),
    used: bytes(s.blocks - s.bfree),
    free: bytes(s.bavail),
  };
}
