import { buildSwaggerServers } from './swagger-servers';

describe('buildSwaggerServers', () => {
  it('always lists the local server first', () => {
    expect(buildSwaggerServers({ port: 3007 })).toEqual([
      { url: 'http://localhost:3007', description: 'Local development server' },
    ]);
  });

  it('keeps root origins only, so paths are not double-prefixed with /api', () => {
    const servers = buildSwaggerServers({
      port: 3000,
      apiPublicUrl: 'https://api.example.com/api/',
      stagingUrl: 'https://staging.example.com/api',
    });
    expect(servers.map((s) => s.url)).toEqual([
      'http://localhost:3000',
      'https://api.example.com',
      'https://staging.example.com',
    ]);
  });

  it('skips unset, invalid and duplicate entries', () => {
    const servers = buildSwaggerServers({
      port: 3000,
      apiPublicUrl: 'http://localhost:3000',
      devUrl: 'not a url',
      productionUrl: 'https://prod.example.com',
    });
    expect(servers).toEqual([
      { url: 'http://localhost:3000', description: 'Local development server' },
      { url: 'https://prod.example.com', description: 'Production server' },
    ]);
  });
});
