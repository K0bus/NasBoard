import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

describe('loadConfig (startup variables only)', () => {
  it('applies defaults with an empty environment', () => {
    const c = loadConfig({});
    expect(c.port).toBe(3000);
    expect(c.dataRoot).toBe('/data');
    expect(c.backupDir).toBe('var/backups');
  });

  it('ignores the variables that moved to /admin', () => {
    const c = loadConfig({ RADARR_URL: 'http://radarr:7878', SEED_RULES: 'not even valid' });
    expect(c).not.toHaveProperty('radarr');
  });

  it('rejects an invalid port', () => {
    expect(() => loadConfig({ PORT: '99999' })).toThrow(ConfigError);
  });

  it('trusts forwarded headers from private networks only by default', () => {
    expect(loadConfig({}).trustProxy).toEqual(['loopback', 'linklocal', 'uniquelocal']);
    expect(loadConfig({ TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: '172.18.0.0/16, 10.0.0.2' }).trustProxy).toEqual([
      '172.18.0.0/16',
      '10.0.0.2',
    ]);
  });
});
