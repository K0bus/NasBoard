import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  it('applies defaults with an empty environment', () => {
    const c = loadConfig({});
    expect(c.port).toBe(3000);
    expect(c.dataRoot).toBe('/data');
    expect(c.torrentPollSeconds).toBe(30);
    expect(c.radarr).toBeUndefined();
    expect(c.pathMappings).toEqual([]);
  });

  it('treats empty strings as unset and trims trailing slashes', () => {
    const c = loadConfig({
      RADARR_URL: 'http://radarr:7878/',
      RADARR_API_KEY: 'k',
      SONARR_URL: '',
    });
    expect(c.radarr).toEqual({ url: 'http://radarr:7878', apiKey: 'k' });
    expect(c.sonarr).toBeUndefined();
  });

  it('requires an API key when a URL is set', () => {
    expect(() => loadConfig({ SEERR_URL: 'http://seerr:5055' })).toThrow(ConfigError);
  });

  it('requires qBittorrent username and password together', () => {
    expect(() =>
      loadConfig({ QBITTORRENT_URL: 'http://gluetun:8080', QBITTORRENT_USERNAME: 'admin' }),
    ).toThrow(/together/);
    expect(loadConfig({ QBITTORRENT_URL: 'http://gluetun:8080' }).qbittorrent).toEqual({
      url: 'http://gluetun:8080',
      username: undefined,
      password: undefined,
    });
  });

  it('rejects non-http URLs', () => {
    expect(() => loadConfig({ KUMA_URL: 'file:///etc/passwd' })).toThrow(ConfigError);
  });

  it('parses path mappings', () => {
    expect(
      loadConfig({ PATH_MAPPINGS: '/downloads=/data/torrents, /media=/data/media' }).pathMappings,
    ).toEqual([
      { from: '/downloads', to: '/data/torrents' },
      { from: '/media', to: '/data/media' },
    ]);
    expect(() => loadConfig({ PATH_MAPPINGS: '/oops' })).toThrow(/PATH_MAPPINGS/);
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
