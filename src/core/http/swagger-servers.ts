export interface SwaggerServer {
  url: string;
  description: string;
}

export interface SwaggerServerSources {
  port: number | string;
  apiPublicUrl?: string;
  devUrl?: string;
  stagingUrl?: string;
  productionUrl?: string;
}

/**
 * Root origin only. The OpenAPI paths already start with `/api`, so a server
 * URL carrying a path would make "Try it out" call `/api/api/...`.
 */
const toOrigin = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
};

/** Servers for the Swagger UI selector: the local one first, no duplicates. */
export function buildSwaggerServers(
  sources: SwaggerServerSources,
): SwaggerServer[] {
  const candidates: [string | undefined, string][] = [
    [`http://localhost:${sources.port}`, 'Local development server'],
    [sources.apiPublicUrl, 'Public API server'],
    [sources.devUrl, 'Development server'],
    [sources.stagingUrl, 'Staging server'],
    [sources.productionUrl, 'Production server'],
  ];
  const seen = new Set<string>();
  const servers: SwaggerServer[] = [];
  for (const [raw, description] of candidates) {
    const url = toOrigin(raw);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    servers.push({ url, description });
  }
  return servers;
}
