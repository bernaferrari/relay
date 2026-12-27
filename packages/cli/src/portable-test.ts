import { portableTestYaml, TestYamlError } from "@relay/core";
import type { TargetDefinition } from "@relay/protocol";
import { UsageError } from "./errors.js";
import {
  findTestInApps,
  listApps,
  pickApp,
  pickTest,
  type EverydayInvoke,
} from "./everyday-names.js";

export async function exportPortableTest(
  invoke: EverydayInvoke,
  name: string,
  appName?: string,
  startUrl?: string,
) {
  const maps = await listApps(invoke);
  const selected = appName ? pickApp(maps, appName) : undefined;
  const { app, test } = selected
    ? { app: selected, test: pickTest(selected, name) }
    : findTestInApps(maps, name);
  try {
    return await portableTestYaml(
      app,
      test,
      async (targetId) => {
        const { targets } = (await invoke("target.list", {})) as { targets: TargetDefinition[] };
        return targets.find((target) => target.id === targetId && target.kind === "browser")
          ?.browser?.startUrl;
      },
      startUrl,
    );
  } catch (error) {
    if (error instanceof TestYamlError) throw new UsageError(error.message);
    throw error;
  }
}
