import { sendDesktopSignInLink } from "../desktop/browser.js";

async function readLink() {
  const input = process.stdin;
  if (input.isTTY) {
    if (process.argv.length !== 2) throw Error();
    process.stderr.write("Paste the one-time approval link (hidden), then press Return. ");
    input.setRawMode(true);
  } else if (process.argv.length !== 3 || process.argv[2] !== "--stdin") {
    throw Error();
  }
  let link = "";
  try {
    input.setEncoding("utf8");
    for await (const chunk of input) {
      if (chunk.includes("\x03") || chunk.includes("\x04")) throw Error();
      link += chunk;
      if (link.length > 16_386) throw Error();
      if (input.isTTY && /[\r\n]/.test(link)) break;
    }
    return link.replace(/\r?\n$|\r$/, "");
  } finally {
    if (input.isTTY) {
      input.setRawMode(false);
      process.stderr.write("\n");
    }
  }
}

try {
  const link = await readLink();
  await sendDesktopSignInLink(link);
  console.log("Link received. Check the test for the browser and desktop results.");
} catch {
  console.error(
    "Handoff failed. Wait for a matching test and supply one fresh link by hidden paste or --stdin.",
  );
  process.exitCode = 1;
}
