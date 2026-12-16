export const repositoryUrl = "https://github.com/bernaferrari/relay";
export const startCommands = [
  `git clone ${repositoryUrl}.git`,
  "cd relay",
  "pnpm run agent-device:install",
  "pnpm run agent-device:build",
  "pnpm install --frozen-lockfile",
  "pnpm run doctor --web",
  "pnpm dev:web",
];
export const siteDescription =
  "Record a test on web, Android, or iOS. Replay it locally from the app, CLI, or MCP and inspect the screenshot for each step.";
export const siteOrigin = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3002").replace(
  /\/$/,
  "",
);
