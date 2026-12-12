export const repositoryUrl = "https://github.com/bernaferrari/relay";
export const startCommands = [
  `git clone ${repositoryUrl}.git`,
  "cd relay",
  "pnpm run agent-device:install",
  "pnpm run agent-device:build",
  "pnpm install --frozen-lockfile",
  "pnpm dev:web",
];
export const siteDescription =
  "Relay gives coding agents eyes and hands on web, Android, and iOS. Tests can be plain-English YAML for Git; recorded replay is deterministic and evidence stays local.";
export const siteOrigin = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3002").replace(
  /\/$/,
  "",
);
