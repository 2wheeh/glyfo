export const GLYFO_VERSION = '0.1.0';

export interface GlyfoOptions {
  readonly cwd?: string;
}

export function getVersion(): string {
  return GLYFO_VERSION;
}
