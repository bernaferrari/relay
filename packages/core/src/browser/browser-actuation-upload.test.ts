import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { MAX_UPLOAD_FILE_BYTES, resolveWorkspaceUploadFile } from "./browser-actuation.js";

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "relay-upload-file-"));
  await mkdir(join(root, "fixtures"), { recursive: true });
  await writeFile(join(root, "fixtures", "avatar.png"), "png-bytes");
  return root;
}

async function writeWorkspaceFile(root: string, path: string, contents = "fixture"): Promise<void> {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents);
}

test("a workspace-relative file resolves to its real path inside the workspace", async () => {
  const root = await workspace();
  try {
    // macOS tmpdir is itself a symlink; the contract returns real paths.
    const realFile = await realpath(join(root, "fixtures", "avatar.png"));
    const resolved = await resolveWorkspaceUploadFile("fixtures/avatar.png", root);
    assert.equal(resolved, realFile);
    // Nested ../ that stays inside the workspace is still inside it.
    const nested = await resolveWorkspaceUploadFile("fixtures/../fixtures/avatar.png", root);
    assert.equal(nested, realFile);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("absolute paths are traversal by contract", async () => {
  const root = await workspace();
  try {
    await assert.rejects(resolveWorkspaceUploadFile("/etc/passwd", root), /workspace-relative/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("dot-dot escapes are rejected even when the file exists", async () => {
  const root = await workspace();
  const outside = await mkdtemp(join(tmpdir(), "relay-upload-outside-"));
  try {
    await writeFile(join(outside, "secret.txt"), "secret");
    const escape = `../${outside.split("/").at(-1)}/secret.txt`;
    await assert.rejects(resolveWorkspaceUploadFile(escape, root), /escapes the workspace root/u);
    await assert.rejects(
      resolveWorkspaceUploadFile("../../etc/passwd", root),
      /escapes the workspace root|does not exist/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("a symlink inside the workspace cannot point outside it", async () => {
  const root = await workspace();
  const outside = await mkdtemp(join(tmpdir(), "relay-upload-outside-"));
  try {
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(join(outside, "secret.txt"), join(root, "fixtures", "link.txt"));
    await assert.rejects(
      resolveWorkspaceUploadFile("fixtures/link.txt", root),
      /escapes the workspace root/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("dotfiles, secret stores, and Relay control state are rejected at any depth", async () => {
  const root = await workspace();
  try {
    const sensitive = [
      ".env",
      ".env.local",
      ".git/config",
      ".GIT/hooks/post-checkout",
      ".ssh/id_rsa",
      ".relay/secrets/model-key.json",
      ".relay/control.sqlite",
      "nested/.env.production",
      "nested/.git/config",
      "fixtures/.hidden.png",
    ];
    for (const file of sensitive) await writeWorkspaceFile(root, file, "secret");
    for (const file of sensitive) {
      await assert.rejects(
        resolveWorkspaceUploadFile(file, root),
        /may contain secrets|not upload fixtures/u,
        file,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("private-key, credential-container, and database extensions are rejected case-insensitively", async () => {
  const root = await workspace();
  try {
    const sensitive = [
      "fixtures/id.key",
      "fixtures/id.PEM",
      "fixtures/cert.p12",
      "fixtures/cert.pfx",
      "fixtures/store.keystore",
      "fixtures/store.JKS",
      "fixtures/control.sqlite",
      "fixtures/control.sqlite3",
      "fixtures/app.db",
      "fixtures/control.sqlite-wal",
      "fixtures/control.db-shm",
      "nested/path/private.KeY",
    ];
    for (const file of sensitive) await writeWorkspaceFile(root, file, "secret");
    for (const file of sensitive) {
      await assert.rejects(resolveWorkspaceUploadFile(file, root), /blocked extension/u, file);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("public certificate fixtures and ordinary files remain uploadable", async () => {
  const root = await workspace();
  try {
    for (const file of ["fixtures/public.cer", "fixtures/public.crt", "fixtures/public.der"]) {
      await writeWorkspaceFile(root, file, "public certificate");
      assert.equal(await resolveWorkspaceUploadFile(file, root), await realpath(join(root, file)));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an innocent symlink name cannot launder a sensitive in-workspace target", async () => {
  const root = await workspace();
  try {
    await writeWorkspaceFile(root, "fixtures/.env", "secret");
    await writeWorkspaceFile(root, "fixtures/server.key", "secret");
    await symlink(join(root, "fixtures", ".env"), join(root, "fixtures", "avatar-link.png"));
    await symlink(join(root, "fixtures", "server.key"), join(root, "fixtures", "key-link.png"));
    await assert.rejects(
      resolveWorkspaceUploadFile("fixtures/avatar-link.png", root),
      /dotfile path segment/u,
    );
    await assert.rejects(
      resolveWorkspaceUploadFile("fixtures/key-link.png", root),
      /blocked extension/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a relocated non-dot Relay state directory inside the workspace stays closed", async () => {
  const root = await workspace();
  const previous = process.env.RELAY_STATE_DIR;
  process.env.RELAY_STATE_DIR = join(root, "state");
  try {
    await writeWorkspaceFile(root, "state/secrets/model-key.json", "secret");
    await assert.rejects(
      resolveWorkspaceUploadFile("state/secrets/model-key.json", root),
      /Relay's control\/state directory/u,
    );
  } finally {
    if (previous === undefined) delete process.env.RELAY_STATE_DIR;
    else process.env.RELAY_STATE_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("missing files, directories, and oversize files fail closed", async () => {
  const root = await workspace();
  try {
    await assert.rejects(
      resolveWorkspaceUploadFile("fixtures/missing.png", root),
      /does not exist/u,
    );
    await assert.rejects(resolveWorkspaceUploadFile("fixtures", root), /is not a file/u);
    const big = join(root, "fixtures", "big.bin");
    await writeFile(big, Buffer.alloc(MAX_UPLOAD_FILE_BYTES + 1, 1));
    await assert.rejects(resolveWorkspaceUploadFile("fixtures/big.bin", root), /small-file limit/u);
    await assert.rejects(resolveWorkspaceUploadFile("  ", root), /non-empty/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
