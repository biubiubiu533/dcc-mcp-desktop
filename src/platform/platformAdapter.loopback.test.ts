import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  detectPlatformCapabilities,
  extractCloudRelayNodePrefix,
  isLoopbackOriginForPort,
  normalizeWorkspaceMediaUrl,
  parseLoopbackOriginPort,
  resolveCueMeshOrigin,
  resolveLocalStudioBridgeOrigin,
  resolveWorkspaceStreamUrl,
  setDesktopCueMeshOrigin,
  switchWorkbenchMode,
  usesManagedCueMeshOrigin,
} from './platformAdapter';

describe('managed CueMesh loopback origins', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setDesktopCueMeshOrigin('http://127.0.0.1:7474');
  });

  it('accepts both IPv4 and IPv6 loopback on a valid port', () => {
    expect(parseLoopbackOriginPort('http://127.0.0.1:19787')).toBe(19787);
    expect(parseLoopbackOriginPort('http://[::1]:19787')).toBe(19787);
    expect(setDesktopCueMeshOrigin('http://[::1]:19787')).toBe(true);
    expect(isLoopbackOriginForPort('http://[::1]:19787', 19787)).toBe(true);
    expect(isLoopbackOriginForPort('http://127.0.0.1:19787', 19787)).toBe(true);
  });

  it('rejects wildcard, LAN, port-0 and malformed origins', () => {
    for (const origin of [
      'http://0.0.0.0:7474',
      'http://192.168.1.10:7474',
      'http://127.0.0.1:0',
      'http://127.0.0.1:65536',
      'http://127.0.0.1:7474/path',
      'https://127.0.0.1:7474',
      'http://localhost:7474',
      'http://elsewhere.invalid:7474',
    ]) {
      expect(parseLoopbackOriginPort(origin), origin).toBeNull();
      expect(setDesktopCueMeshOrigin(origin), origin).toBe(false);
    }
  });

  it('resolves the managed origin and keeps it distinct from a user selection', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420' },
      localStorage: { getItem: () => null },
    });
    expect(setDesktopCueMeshOrigin('http://[::1]:19787')).toBe(true);
    expect(resolveCueMeshOrigin()).toBe('http://[::1]:19787');
    expect(usesManagedCueMeshOrigin('http://[::1]:19787')).toBe(true);
    expect(usesManagedCueMeshOrigin('http://127.0.0.1:19787')).toBe(false);
  });

  it('rebases legacy media bridge URLs to the authenticated Range endpoint', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420' },
      localStorage: { getItem: () => null },
    });
    expect(normalizeWorkspaceMediaUrl(
      'http://127.0.0.1:17475/api/media?path=C%3A%2Fexports%2Fclip.mp4&v=2',
    )).toBe('http://127.0.0.1:7474/api/v1/files/stream?path=C%3A%2Fexports%2Fclip.mp4');
    expect(normalizeWorkspaceMediaUrl('   ')).toBe('');
    expect(normalizeWorkspaceMediaUrl('https://example.com/clip.mp4')).toBe('https://example.com/clip.mp4');
  });

  it('extracts cloud relay node prefixes and resolves origins across surfaces', () => {
    expect(extractCloudRelayNodePrefix('/r/node_01/chat')).toBe('/r/node_01');
    expect(extractCloudRelayNodePrefix('/r/node-02')).toBe('/r/node-02');
    expect(extractCloudRelayNodePrefix('/chat')).toBeNull();
    expect(extractCloudRelayNodePrefix('')).toBeNull();

    vi.stubGlobal('window', {
      location: { search: '?cuemesh=https%3A%2F%2Fmesh.example%2F', protocol: 'https:', hostname: 'mesh.example', port: '', origin: 'https://mesh.example', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveCueMeshOrigin()).toBe('https://mesh.example');

    vi.stubGlobal('window', {
      location: { search: '', protocol: 'https:', hostname: 'relay.example', port: '', origin: 'https://relay.example', pathname: '/r/abc/view' },
      localStorage: { getItem: () => null },
    });
    expect(resolveCueMeshOrigin()).toBe('https://relay.example/r/abc');

    vi.stubGlobal('window', {
      location: { search: '', protocol: 'http:', hostname: '192.168.1.20', port: '4173', origin: 'http://192.168.1.20:4173', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveCueMeshOrigin()).toBe('http://192.168.1.20:7474');

    vi.stubGlobal('window', {
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '8080', origin: 'http://127.0.0.1:8080', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveCueMeshOrigin()).toBe('http://127.0.0.1:8080');

    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/' },
      localStorage: { getItem: () => 'http://127.0.0.1:7474/' },
    });
    setDesktopCueMeshOrigin('http://127.0.0.1:19888');
    expect(resolveCueMeshOrigin()).toBe('http://127.0.0.1:19888');

    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/' },
      localStorage: { getItem: () => 'http://127.0.0.1:9999' },
    });
    expect(resolveCueMeshOrigin()).toBe('http://127.0.0.1:9999');
    expect(usesManagedCueMeshOrigin('http://127.0.0.1:19888')).toBe(false);
  });

  it('resolves local studio bridge origins and stream URLs', () => {
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveLocalStudioBridgeOrigin()).toBe('http://127.0.0.1:7474');

    vi.stubGlobal('window', {
      location: { search: '', protocol: 'https:', hostname: 'remote.example', port: '', origin: 'https://remote.example', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveLocalStudioBridgeOrigin()).toBeNull();

    vi.stubGlobal('window', {
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/r/n1' },
      localStorage: { getItem: () => null },
    });
    expect(resolveLocalStudioBridgeOrigin()).toBeNull();

    vi.stubGlobal('window', {
      location: { search: '?mobile=1', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveLocalStudioBridgeOrigin()).toBeNull();

    vi.stubGlobal('window', {
      location: { search: '?bridge=http%3A%2F%2F127.0.0.1%3A18000%2F', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveLocalStudioBridgeOrigin()).toBe('http://127.0.0.1:18000');

    vi.stubGlobal('window', {
      location: { search: '?cuemesh=http%3A%2F%2F127.0.0.1%3A19000', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveLocalStudioBridgeOrigin()).toBe('http://127.0.0.1:19000');

    vi.stubGlobal('window', {
      location: { search: '', protocol: 'http:', hostname: '127.0.0.1', port: '1420', origin: 'http://127.0.0.1:1420', pathname: '/' },
      localStorage: { getItem: () => null },
    });
    expect(resolveLocalStudioBridgeOrigin()).toBe('http://127.0.0.1:17475');

    expect(resolveWorkspaceStreamUrl('https://cdn.example/a.mp4')).toBe('https://cdn.example/a.mp4');
    expect(resolveWorkspaceStreamUrl('blob:http://127.0.0.1/1')).toBe('blob:http://127.0.0.1/1');
    expect(resolveWorkspaceStreamUrl('data:text/plain,hi')).toBe('data:text/plain,hi');
    expect(resolveWorkspaceStreamUrl('/tmp/a b.mp4')).toBe('http://127.0.0.1:7474/api/v1/files/stream?path=%2Ftmp%2Fa%20b.mp4');
  });

  it('detects platform capabilities and switches workbench mode safely', () => {
    vi.stubGlobal('window', {
      location: { search: '?surface=auroraview', pathname: '/', hostname: '127.0.0.1', href: 'http://127.0.0.1:1420/?workbench=gateway&tab=1' },
      navigator: { userAgent: 'Mozilla/5.0' },
      innerWidth: 1200,
    });
    expect(detectPlatformCapabilities().surface).toBe('dcc-auroraview');

    vi.stubGlobal('window', {
      location: { search: '', pathname: '/', hostname: 'remote.example' },
      navigator: { userAgent: 'iPhone' },
      innerWidth: 900,
    });
    expect(detectPlatformCapabilities()).toMatchObject({
      surface: 'mobile-web',
      isMobileWeb: true,
      isRemoteOrigin: true,
      canProvisionLocalAgentFiles: false,
    });

    vi.stubGlobal('window', {
      location: { search: '', pathname: '/', hostname: '127.0.0.1' },
      navigator: { userAgent: 'Desktop' },
      innerWidth: 1440,
    });
    expect(detectPlatformCapabilities().surface).toBe('desktop-web');

    const assign = vi.fn();
    const setItem = vi.fn(() => {
      throw new Error('storage blocked');
    });
    vi.stubGlobal('window', {
      location: { href: 'http://127.0.0.1:1420/?workbench=gateway&view=home', assign },
      localStorage: { setItem },
    });
    switchWorkbenchMode('personal');
    expect(setItem).toHaveBeenCalledWith('dcc_buddy_workbench_mode_v2', 'personal');
    expect(assign).toHaveBeenCalledWith('http://127.0.0.1:1420/?view=home');
  });
});
