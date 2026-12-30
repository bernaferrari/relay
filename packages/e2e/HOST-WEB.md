# Host Fleet on the web

Use Fleet Web to watch live results and manage a self-hosted lab from a browser. A dedicated gateway serves the UI and enforces permissions. Each workspace connects to one coordinator. The Macs still run desktop tests and own the test devices. The gateway needs a viewer or operator file from the [coordinator setup](HOST.md) for each workspace. Keep worker credentials, `server.json` and database logins off the gateway.

| Where you are                        | Start here                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| No infrastructure                    | [Try Fleet on one Mac](#try-fleet-on-one-mac)                                                                 |
| An existing coordinator              | [Open it locally](#connect-a-local-browser) or [set up team sign-in](#set-up-team-sign-in)                    |
| Several labs                         | [Host separate workspaces](#host-separate-workspaces)                                                         |
| A VM, bare metal or a container host | [Build a portable release](#build-a-portable-release) and [publish it behind HTTPS](#publish-it-behind-https) |
| Google Cloud                         | [Use a private Compute Engine deployment](#google-cloud)                                                      |

## Try Fleet on one Mac

Use Node 24 or newer and the pnpm version pinned in the repository. Run `pnpm install --frozen-lockfile` once from the repository root, then start a temporary fleet.

```sh
pnpm fleet:web:demo
```

Open the printed loopback URL. Two local workers run 20 offline tests with one deliberate failure. This temporary workspace gives you administrator access. Try assigning an owner, pausing a worker or rerunning the reviewed plan. The deliberate fault will fail again.

Press Ctrl+C to stop the website, workers and coordinator. The trial deletes its temporary credentials and reports. Exit 1 reflects the intentional failure. For a viewer-only trial or a different workload, [run a monitored rehearsal](HOST.md#manage-the-fleet-in-relay) and use its printed viewer command.

## Connect a local browser

With an existing deployment, start one of these commands on a trusted workstation.

```sh
pnpm fleet:web --viewer "$HOME/relay-host/viewer.json"
# For local administrative access, use this command instead.
pnpm fleet:web --operator "$HOME/relay-host/operator.json"
```

Local access requires no identity provider. Anyone who can access the listener on this computer can use the selected role. Keep it on loopback and do not publish or tunnel a local operator session. The default address is `http://127.0.0.1:8791`. Use `--port 0` to select a free local port.

## Set up team sign-in

Use a dedicated HTTPS origin such as `https://qa.example.test`. Replace that placeholder with a DNS name you control before registering providers. Use a separate origin for the private coordinator. Point browsers only at the gateway. The frontend and API share one origin at the root path.

Register a **web application** with each trusted OpenID Connect (OIDC) issuer using the authorization code flow, PKCE S256 and a client secret. Set each exact sign-in redirect URI to `<origin>/auth/callback/<id>`. The gateway requests the `openid`, `profile` and `email` scopes. Optional `scopes` add provider-specific grants. Relay checks signed ID tokens. Configure the issuer to include required claims there.

| Provider                  | Example redirect URI                            | Setup                                                                                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Google Workspace          | `https://qa.example.test/auth/callback/google`  | Set up a [Google web client](https://developers.google.com/identity/openid-connect/openid-connect). The `domain` rule requires both a verified email and a matching Google hosted-domain claim (`hd`).                                                             |
| Okta                      | `https://qa.example.test/auth/callback/okta`    | Set the exact issuer for your authorization server. [Configure a groups claim](https://developer.okta.com/docs/guides/customize-tokens-groups-claim/main/) containing only approved team groups. Request `groups` if your authorization server defines that scope. |
| Other corporate providers | `https://qa.example.test/auth/callback/company` | Use the issuer in the provider's discovery document. Choose one that supports OIDC discovery and signs ID tokens with RS256, ES256 or PS256. A SAML-only directory needs an OIDC broker.                                                                           |

Create `/etc/relay-web/web.json` outside the checkout and release. Configure only the providers in use. Give each a unique `id` and label. An ID starts with a lowercase letter and may include lowercase letters, digits, hyphens and underscores. Use the exact HTTPS origin without a path, query or trailing slash.

```json
{
  "workspace": "Quality lab",
  "origin": "https://qa.example.test",
  "credential": "/etc/relay-web/operator.json",
  "access": "operator",
  "sessionMinutes": 60,
  "providers": [
    {
      "id": "google",
      "label": "Google Workspace",
      "issuer": "https://accounts.google.com",
      "clientId": "YOUR_GOOGLE_CLIENT_ID",
      "clientSecret": "YOUR_GOOGLE_CLIENT_SECRET",
      "rules": [
        { "role": "viewer", "domain": "example.com" },
        { "role": "reviewer", "email": "triage@example.com" },
        { "role": "admin", "subject": "YOUR_ADMIN_SUBJECT_ID" }
      ]
    },
    {
      "id": "okta",
      "label": "Okta",
      "issuer": "https://your-company.okta.com/oauth2/default",
      "clientId": "YOUR_OKTA_CLIENT_ID",
      "clientSecret": "YOUR_OKTA_CLIENT_SECRET",
      "groupsClaim": "groups",
      "scopes": ["groups"],
      "rules": [
        { "role": "viewer", "group": "qa-observers" },
        { "role": "operator", "group": "qa-operators" }
      ]
    }
  ]
}
```

Replace all example domains, claims and credentials before startup. Use the issuer's stable `sub` identifier for privileged individual accounts. The default token endpoint authentication method is `client_secret_post` for Google and `client_secret_basic` for other issuers. Override `tokenAuthMethod` if your issuer needs the other method.

Deliver the gateway config and the selected coordinator credential as regular files owned by the service user, mode 0600, inside a 0700 directory. Use an absolute path as seen by the running process. Mounted secrets must meet these checks. For symlink-based secret volumes, copy the two files into a private runtime directory with the correct owner and permissions at startup. Keep client secrets out of browser bundles, build arguments, container images and request logs.

### Grant the minimum access

Each rule grants access independently with exactly one selector. For example, separate `domain` and `group` rules grant access to either match. To require both, create a restricted group in your provider and grant access only to that group. An account matching no rule is denied. Group names and subject IDs are exact. The configured groups claim must be an array of strings in the ID token. Email rules require a verified address.

| Role       | Additional capabilities                                                                                                         | Permission names                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `viewer`   | Inspect live runs, results, workers, investigation summaries and capacity                                                       | Everyone with access                                                      |
| `reviewer` | Read run activity, inspect failures, assign owners and resolve investigations                                                   | `events`, `investigate`, `assign`, `resolve`                              |
| `operator` | Rerun reviewed plans and cancel active runs                                                                                     | `rerun`, `cancel`                                                         |
| `admin`    | Pause and enable workers, acknowledge holds, configure workers, view published evidence, read the audit log and revoke sessions | `drain`, `enable`, `acknowledge`, `configure`, `media`, `audit`, `revoke` |

By default each role includes the preceding rows. Add `permissions` to a rule to grant a subset of that role. An empty list grants only basic viewing. Relay rejects unknown, repeated or higher-level permissions. These examples let one team rerun tests without cancelling them and another read the audit log without changing the fleet.

```json
[
  { "role": "operator", "group": "rerun-team", "permissions": ["events", "rerun"] },
  { "role": "admin", "group": "compliance", "permissions": ["audit"] }
]
```

Permissions add up across all matching rules for the chosen provider. The account menu shows the highest matching role and the effective permissions. Pair `audit` with `revoke` for session management in the UI. Viewing evidence requires both `investigate` and `media`, plus a configured `mediaRoot`. For a read-only deployment set `access` to `viewer` and use the corresponding `viewer.json`. That caps every account at viewer. For additional permissions, use `operator` and `operator.json` with explicit role rules. The gateway keeps the coordinator credential server-side.

### Keep sessions and audit history across restarts

The default gateway keeps sign-ins, sessions and searchable audit history in memory. Restarting clears them. For a persistent hosted workspace, add these fields alongside `sessionMinutes` in the configuration.

```json
{
  "stateDirectory": "/var/lib/relay-web/quality",
  "auditDays": 30
}
```

Use one private directory per workspace on a durable **local** disk. Use one gateway process for these origins. SQLite [write-ahead logging](https://sqlite.org/wal.html) requires shared memory on the same host. Do not place this directory on a network share. The gateway creates missing directories if the parent is writable. Existing directories must belong to the service account with mode 0700. Protect `fleet-web.sqlite`, its side files and backups like credentials. The database stores account display names and grants, hashes of session cookies and temporary sign-in data. Sign-in transactions are single-use and expire after five minutes.

Fleet sessions last up to `sessionMinutes` (5–480, default 480). Restart after editing rules, client secrets or other gateway settings. A change to the workspace configuration invalidates its sessions and pending sign-ins while keeping its audit log. Use a fresh directory when changing the origin. A provider-side group change alone takes effect on the next sign-in. Signing out of Fleet clears that browser's workspace session. The identity provider manages its own sign-in separately.

Open **Audit log** to search by action, provider ID, account ID, resource or run. Filter by outcome, expand an event to see the full account ID, then use **Filter by account** to review related events. Account IDs are opaque hashes of the issuer and subject. With session management access, select **Revoke sessions** on another account's event and confirm. This signs the account out of the workspace on every device. To prevent another sign-in, remove access at the provider or in the gateway rules as well.

The gateway keeps at most 50,000 audit entries per workspace for `auditDays` (1–365, default 30). It also writes structured events to standard output. Protect those logs and configure their retention separately. For integration, an authorized same-origin session can read `GET /api/audit?q=rerun&outcome=allowed&limit=50`. Use the response's optional `next` value as `before` on the next request with the same filters. Results are newest first, with a maximum of 100 per request.

### Host separate workspaces

One gateway listener can serve 1–32 hosted workspaces. Make a full configuration like the example above for each lab. Use a unique label, HTTPS hostname, coordinator credential file and token for each one. Different ports on the same hostname share cookies and are rejected. Keep state directories and evidence directories separate. Register the exact callback for each origin with its providers.

Combine the configurations into a private file with one top-level `workspaces` array. For example, run this as the service account in a private staging directory containing the two input files. The shell refuses to overwrite an existing output file.

```sh
(
  set -C
  umask 077
  jq -s '{workspaces: .}' west.json east.json > web.json
)
```

Start with `--config` as usual. Configure each hostname on the HTTPS proxy to forward to the same gateway with the original Host header. Unknown hosts are rejected. In the signed-in header, open the workspace name to switch labs. Each destination checks its own sign-in and permissions. Members see the labels and hostnames of all workspaces in this configuration. Use separate gateway deployments if those details are private or if labs need independent service accounts and filesystems.

## Manage workers and inspect evidence

Use [the Mac agent guide](deploy/mac-agents/README.md) to pair a paused worker, confirm release changes and publish reviewed media. On one computer, add `--media-root /absolute/private/path` to `--operator`. In a hosted workspace use `"mediaRoot": "/absolute/private/path"` in that workspace’s configuration. The default keeps screenshots, recordings and logs on the worker. Each workspace needs its own storage and retention policy.

Use [the operations guide](deploy/operations/README.md) to run the local fault rehearsal and set up CI checks and scheduled health reports.

### Open a paused Mac in your desktop gateway

This optional handoff connects Fleet Web to an existing company HTTPS desktop gateway. The gateway must authenticate each user independently, enforce per-Mac access and handle viewing, input and session expiry. Relay does not stream a desktop, forward credentials or lock out other users. A person with a saved link can go directly to the gateway, so enforce the access policy there as well.

In the hosted workspace with `access` set to `operator`, add a static allowlist of one URL per worker. Use a separate hostname from every Fleet site. Use a stable SSO landing path without tokens, credentials, query parameters, encoded delimiters or fragments. Each worker and URL must be unique within the workspace.

```json
{
  "desktopGateways": [
    { "worker": "mac-west", "url": "https://desktops.example.test/macs/west" },
    { "worker": "mac-east", "url": "https://desktops.example.test/macs/east" }
  ]
}
```

Add an explicit rule to the appropriate provider. The `desktop` permission is available to operators and administrators only. Neither role includes it by default. This example grants only handoff access in addition to basic viewing. Use it alongside existing rules to grant other actions separately.

```json
{ "role": "operator", "group": "qa-desktop-team", "permissions": ["desktop"] }
```

1. In **Fleet → Workers**, have an administrator pause the worker. Let current work finish and wait for the worker process to stop. A managed Mac needs a recent agent heartbeat and no pairing in progress. Resolve holds separately.
2. Select **Open desktop** and confirm. The browser sends a same-origin POST with the observed control revision. Fleet checks your session and the current coordinator state and records the decision before giving the browser the configured URL. The audit log records the actor and worker without the destination. No worker process starts.
3. The same tab opens the company gateway. Sign in there and coordinate with other operators before taking control. End that session, leave the Mac in its expected test state, then have an administrator explicitly enable the worker. Relay never resumes automation on tab close. Another administrator can still enable it during a session.

For a dry run, use `pnpm test:fleet:web`. The browser test intercepts the fixture destination locally and checks that Fleet sends no session cookie or referrer to it. No real remote gateway is contacted.

### Sync reviewed screenshots to Fleet

For automatic delivery after review, choose a private staging directory on the worker and a separate, existing local or mounted Fleet `mediaRoot`. Both directories must be private to the publisher account, support hard links and live outside the project and receipts. Use distinct roots per workspace. Keep the stage inaccessible to untrusted jobs. The sync process trusts whoever can write approval records there. A hash detects changed bytes and cannot authenticate the reviewer.

After checking **every screenshot in the batch**, stage the approved content.

```sh
umask 077
pnpm e2e:host:media --project "$PROJECT" --run "$RECEIPT_DIR" --index 1 \
  --stage-screenshots --reviewed --out "$HOME/reviewed-stage"
```

On the publisher host, use the canonical absolute paths to the two directories. Omit `--watch` for one pass, or supervise this command for continuous delivery.

```sh
pnpm e2e:host:media --sync-approved "$HOME/reviewed-stage" --out "$MEDIA_ROOT" --watch
```

The publisher polls every 15 seconds for approval records. It never opens raw runner output. Each record binds the plan, verified report and exact PNG or JPEG digests. Only images marked fully redacted can enter staging. Review remains necessary because the runner can miss sensitive content. Logs and videos stay out of this sync. Each pass handles up to eight batches, with at most 128 images, 8 MiB per image and 64 MiB per batch. A corrupt or conflicting file leaves its approval pending and increments `failed` in the counts. Inspect the stage and destination before retrying. A one-shot pass exits with status 2 on failures.

Successful delivery marks the approval as sent. It will not recreate a copy later removed by gateway retention. Treat both locations as sensitive. Configure retention for staged images, approval records and served copies separately. The gateway continues to require the report, matching hashes and both `investigate` and `media` permissions. No upload endpoint or external storage service is added.

## Build a portable release

From a trusted checkout with dependencies installed, run the following on a build machine.

```sh
pnpm test:fleet:web:pack
pnpm fleet:web:pack --out "$PWD/fleet-release"
```

Use a new output path. The [packager](deploy/fleet-web/pack.mjs) produces a Node 24 bundle (`fleet.mjs`), browser assets, a Dockerfile, systemd and NGINX templates and `SHA256SUMS`. Transfer the release directory over a trusted channel. Check it against the original build manifest, for example with `sha256sum -c SHA256SUMS` under Linux or `shasum -a 256 -c SHA256SUMS` on macOS. A manifest transferred with an untrusted bundle cannot authenticate the publisher.

The destination needs only Node 24 or newer for the gateway. It can run without pnpm, Electron, a browser installation or the source tree. From the release directory run the following behind a private TLS proxy.

```sh
node fleet.mjs --config /etc/relay-web/web.json
```

For a trusted local workstation, run `node fleet.mjs --viewer /absolute/path/to/viewer.json` or use `--operator` for administrator access. The release includes the website and web gateway. Install the coordinator and workers separately.

To run the same deployment from the checkout, use `pnpm fleet:web --config /etc/relay-web/web.json`. When the web build already exists, `pnpm fleet:web:serve` accepts the same options.

## Publish it behind HTTPS

```text
Browser → HTTPS qa.example.test → NGINX → 127.0.0.1:8791 Fleet Web
                                                 ├─ HTTPS → trusted identity providers
                                                 └─ HTTPS → private coordinator ← lab workers
```

Use a valid certificate for the gateway name and private routing or VPN for authorized clients. Restrict the coordinator to workers, trusted automation and the gateway. When gateway and coordinator run on the same host, the gateway may use a coordinator credential pointing at its loopback listener. Separate hosts need a reachable private HTTPS coordinator origin. With a private CA, set [NODE_EXTRA_CA_CERTS](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) to a readable absolute CA bundle path before starting Node.

1. Include the [NGINX server block](deploy/fleet-web/relay-fleet-web.nginx.conf) in `http {}`. Replace the listen address, DNS name, allowed network and certificate paths. Run `nginx -t` before enabling it.
2. Pass the original Host, Origin, Cookie, Set-Cookie and CSRF headers unchanged. The gateway uses its configured origin. Never synthesize a missing browser Origin or rewrite the callback URL. Disable logging of callback query strings, cookies, headers and request bodies along the entire chain, including any load balancer.
3. Turn off [response buffering, proxy retries and caching](https://nginx.org/en/docs/http/ngx_http_proxy_module.html). Live updates use Server-Sent Events on `/api/live`. Keep the read timeout above 30 seconds. Do not expose the coordinator HTTP API or Relay's trusted local administration service through this proxy.

### Linux service

Place the portable release under `/opt/relay-web` with root-owned files readable by the dedicated non-login `relay-web` user and group. Install Node at `/usr/bin/node`. Give that user access to the private configuration and credentials. Review and install the [service unit](deploy/fleet-web/relay-fleet-web.service) under `/etc/systemd/system`. Its [StateDirectory](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#RuntimeDirectory=) provides a private writable `/var/lib/relay-web` for optional workspace state. Then verify the unit and start the service from an administrator session.

```sh
systemd-analyze verify /etc/systemd/system/relay-fleet-web.service
systemctl daemon-reload
systemctl enable --now relay-fleet-web.service
systemctl status relay-fleet-web.service
```

### Container

Build the [image](deploy/fleet-web/Dockerfile) from the release directory. The container requires SSO and listens on its private network interface. Mount the private configuration directory read-only. Use a non-root UID/GID matching the owner of the mounted files inside the container. The example assumes a Linux host with direct UID mapping. Use the private HTTPS address of a coordinator reachable from the container. Its own loopback belongs to the container.

```sh
docker build --tag relay-fleet-web:local .
docker run --name relay-fleet-web --read-only --cap-drop ALL \
  --security-opt no-new-privileges --restart unless-stopped \
  --user "$(id -u relay-web):$(id -g relay-web)" \
  --mount type=bind,src=/etc/relay-web,dst=/etc/relay-web,readonly \
  --publish 127.0.0.1:8791:8791 relay-fleet-web:local
```

For persistent sessions, create `/var/lib/relay-web` on the host with mode 0700 owned by the service user. Add `--mount type=bind,src=/var/lib/relay-web,dst=/var/lib/relay-web` to `docker run` before the image name. Keep the configuration mount read-only.

Pin a reviewed base image digest with `--build-arg NODE_IMAGE=...` for repeatable builds. Use [read-only bind mounts](https://docs.docker.com/engine/storage/bind-mounts/) and a private container network. Follow [Docker's port publishing guidance](https://docs.docker.com/engine/network/port-publishing/) and use Engine 28 or newer for loopback publishing. Restrict the host firewall to the HTTPS proxy.

### Google Cloud

Use the [private Compute Engine and Cloud SQL setup](HOST-GOOGLE-CLOUD.md) for the coordinator. Run Fleet Web as the Linux service on a private VM reachable through your lab network. Its identity does not need Cloud SQL access. Permit private HTTPS from the gateway to the coordinator and outbound HTTPS to the trusted issuer's discovery, token and signing-key endpoints. A VM without an external address may use [Cloud NAT](https://docs.cloud.google.com/nat/docs/overview) or your organization's approved egress path. Browser clients must be able to reach both the provider and the gateway callback. Workers remain on the Macs.

## Repeat failed tests

Open **Fleet → Runs** and select a completed run. Operators with the `rerun` permission can choose **Rerun failures** when the coordinator has verified a smaller set of failed tests. The count includes every member of a failed serial group. Required setup runs again. **Rerun all** repeats the entire selection in the current run. When only the full selection is available the button reads **Rerun tests**.

Both options can change app data, accounts or devices. Review the selection before confirming. A failure rerun keeps the same project, build, runner and time budget. It gets its own selection digest and never changes the original release verdict. A successful subset only proves the cases it ran. Submit a fresh full plan for a new release decision.

Relay rechecks the retained reports before selecting failures. Incomplete runs, runner and cleanup errors, expired evidence and unresolved worker holds do not qualify. Workers derive literal title filters from the pinned local inventory. If duplicate titles, changed IDs or serial grouping select a different set, launch stops before any test runs. Use distinct full test titles and keep secrets out of them. Workers pass the filter to the local E2E command. Update the coordinator, gateway and workers together before using this feature.

Each source has one successor. Repeating the same request returns the existing run, including after a coordinator restart. A conflicting request to switch scope is rejected. Follow **View rerun** to inspect the successor.

## Verify before enabling team access

Run `pnpm test:fleet:web` from the repository root with OpenSSL and a supported Chromium browser installed. The browser test uses loopback HTTPS, signed test issuers and a disposable coordinator. It exercises both sign-in choices, access levels, a live rerun, outage handling, expiry and automated accessibility checks. Verify the real deployment separately.

- From an allowed client, check `curl --fail https://qa.example.test/health` for `{"ok":true}`. This checks the gateway process. Confirm actual coordinator access after login.
- In a private browser window, confirm a signed-out `GET /api/status` is denied. Check a user outside the access rules, a viewer and an operator separately. Verify that reloading preserves the session and that signing out closes access.
- Run an offline rehearsal or a reviewed smoke test. Check that new worker activity reaches the browser without reloading and that a viewer cannot trigger a rerun. Test an operator rerun only on a plan safe to repeat. Verify that the linked run covers the selection you confirmed and preserves the original verdict.
- If progress stops, check proxy buffering and the `/api/live` connection. If login fails, check the exact issuer, registered callback, client authentication method, group scopes and verified claims. Avoid sharing cookies, callback parameters or tokens in support tickets.
