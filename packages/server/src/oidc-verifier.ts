import { createRemoteJWKSet, customFetch, jwtVerify, type FetchImplementation } from "jose";
import {
  verifiedExternalIdentity,
  externalIdentityGrant,
  type ExternalIdentityVerifier,
} from "./external-identity.js";
import { privateServerConfig } from "./private-server-config.js";

function text(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 2048 || /\s/u.test(value))
    throw new Error("Invalid OIDC setting");
  return value;
}

function endpoint(value: unknown): URL {
  const url = new URL(text(value));
  if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) {
    throw new Error("Expected an HTTPS issuer or JWKS URL");
  }
  return url;
}

/** Load immutable grants once. Only this operator-maintained list supplies roles.
 * The issuer's claims identify a subject, never an organization or role. */
function subjectGrants(config: Record<string, unknown>) {
  if (!Array.isArray(config.subjects) || !config.subjects.length)
    throw new Error("Missing subjects");
  const grants = new Map<string, ReturnType<typeof externalIdentityGrant>>();
  for (const entry of config.subjects) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !Object.hasOwn(entry, "actorKind") ||
      grants.has(entry.subject)
    ) {
      throw new Error("Invalid or duplicate subject");
    }
    const grant = externalIdentityGrant({
      subject: entry.subject,
      actorKind: entry.actorKind,
      organizationId: text(config.organizationId),
      projectRoles: entry.projectRoles,
    });
    grants.set(grant.subject, grant);
  }
  return grants;
}

/** RFC 9068 access tokens only. The remote key resolver is pinned to the host
 * configuration. The optional transport is used for offline contract tests. */
export function oidcAccessTokenVerifier(
  config: Record<string, unknown>,
  transport?: FetchImplementation,
): ExternalIdentityVerifier {
  const issuer = text(config.issuer);
  endpoint(issuer);
  const audience = text(config.audience);
  const clientId = text(config.clientId);
  const requiredScope = text(config.requiredScope);
  const grants = subjectGrants(config);
  const jwks = createRemoteJWKSet(endpoint(config.jwksUri), {
    ...(transport ? { [customFetch]: transport } : {}),
    timeoutDuration: 5000,
    cacheMaxAge: 300_000,
  });
  return {
    async verifyBearerToken({ token, now }) {
      if (token.length > 16_384) return null;
      const { payload } = await jwtVerify(token, jwks, {
        algorithms: ["RS256", "ES256"],
        typ: "at+jwt",
        issuer,
        audience,
        requiredClaims: ["exp", "sub", "iat", "jti", "client_id", "scope"],
        currentDate: new Date(now),
        maxTokenAge: "1h",
      });
      if (
        typeof payload.sub !== "string" ||
        typeof payload.exp !== "number" ||
        typeof payload.jti !== "string" ||
        !payload.jti.trim() ||
        payload.client_id !== clientId ||
        (payload.azp !== undefined && payload.azp !== clientId) ||
        payload.cnf !== undefined ||
        typeof payload.scope !== "string" ||
        !payload.scope.split(" ").includes(requiredScope)
      )
        return null;
      const grant = grants.get(payload.sub);
      if (!grant) return null;
      return verifiedExternalIdentity({
        ...grant,
        expiresAt: payload.exp * 1000,
      });
    },
  };
}

export async function oidcServerOptions(argv: readonly string[]) {
  const index = argv.indexOf("--oidc-config");
  if (
    argv.some((arg) => arg.startsWith("--oidc-config=")) ||
    index !== argv.lastIndexOf("--oidc-config")
  ) {
    throw new Error("Pass --oidc-config once followed by an absolute path");
  }
  if (index === -1) return {};
  try {
    const path = argv[index + 1];
    if (!path) throw new Error();
    const config = await privateServerConfig(path);
    return {
      externalIdentityVerifier: oidcAccessTokenVerifier(config),
      requireAuthentication: true,
    };
  } catch {
    throw new Error(
      "Invalid --oidc-config. Check the absolute path, owner-only permissions, issuer, client, scope and subject grants.",
    );
  }
}
