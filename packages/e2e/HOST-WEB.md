# Host Fleet on the web

Use Fleet Web to watch live results and manage a self-hosted lab from a browser. A dedicated gateway serves the UI and enforces permissions. It talks to one coordinator. The Macs still run desktop tests and own the test devices. The gateway needs a viewer or operator file from the [coordinator setup](HOST.md), never a worker credential, `server.json` or a database login.

| Where you are                        | Start here                                                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| No infrastructure                    | [Try Fleet on one Mac](#try-fleet-on-one-mac)                                                                 |
| An existing coordinator              | [Open it locally](#connect-a-local-browser) or [set up team sign-in](#set-up-team-sign-in)                    |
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

The highest matching role from the provider used to sign in wins. Each rule grants access independently with exactly one selector. For example, separate `domain` and `group` rules grant access to either match. To require both, create a restricted group in your provider and grant access only to that group. An account matching no rule is denied. Group names and subject IDs are exact. The configured groups claim must be an array of strings in the ID token. Email rules require a verified address.

| Role       | Additional capabilities                                                  |
| ---------- | ------------------------------------------------------------------------ |
| `viewer`   | Inspect live runs, results, workers, investigations and capacity         |
| `reviewer` | Inspect run activity, assign owners and resolve recovered investigations |
| `operator` | Rerun a reviewed plan and cancel active runs                             |
| `admin`    | Pause and enable workers and acknowledge inspected holds                 |

For a read-only deployment set `access` to `viewer` and use the corresponding `viewer.json`. That caps every account at viewer. For changes, use `operator` and `operator.json` with explicit role rules. The gateway keeps the coordinator credential server-side. A single workspace is a display label for one fleet. Use separate gateways, origins and coordinator credentials for separate access boundaries.

Use one gateway process per origin. Sign-in transactions and sessions live in memory. Restarting signs everyone out. A session lasts up to `sessionMinutes` (5–480, default 480). Roles are determined at sign-in. Restart the gateway after rotating secrets or changing rules, or to invalidate current sessions immediately. Signing out of Fleet clears its session. Corporate identity sessions are managed by the provider.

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

Place the portable release under `/opt/relay-web` with root-owned files readable by the dedicated non-login `relay-web` user and group. Install Node at `/usr/bin/node`. Give that user the two private files described above. Review and install the [service unit](deploy/fleet-web/relay-fleet-web.service) under `/etc/systemd/system`. Then verify the unit and start the service from an administrator session.

```sh
systemd-analyze verify /etc/systemd/system/relay-fleet-web.service
systemctl daemon-reload
systemctl enable --now relay-fleet-web.service
systemctl status relay-fleet-web.service
```

### Container

Build the [image](deploy/fleet-web/Dockerfile) from the release directory. The container requires SSO and listens on its private network interface. Mount only the private gateway directory. Use a non-root UID/GID matching the owner of the mounted files inside the container. The example assumes a Linux host with direct UID mapping. Use the private HTTPS address of a coordinator reachable from the container. Its own loopback belongs to the container.

```sh
docker build --tag relay-fleet-web:local .
docker run --name relay-fleet-web --read-only --cap-drop ALL \
  --security-opt no-new-privileges --restart unless-stopped \
  --user "$(id -u relay-web):$(id -g relay-web)" \
  --mount type=bind,src=/etc/relay-web,dst=/etc/relay-web,readonly \
  --publish 127.0.0.1:8791:8791 relay-fleet-web:local
```

Pin a reviewed base image digest with `--build-arg NODE_IMAGE=...` for repeatable builds. Use [read-only bind mounts](https://docs.docker.com/engine/storage/bind-mounts/) and a private container network. Follow [Docker's port publishing guidance](https://docs.docker.com/engine/network/port-publishing/) and use Engine 28 or newer for loopback publishing. Restrict the host firewall to the HTTPS proxy.

### Google Cloud

Use the [private Compute Engine and Cloud SQL setup](HOST-GOOGLE-CLOUD.md) for the coordinator. Run Fleet Web as the Linux service on a private VM reachable through your lab network. Its identity does not need Cloud SQL access. Permit private HTTPS from the gateway to the coordinator and outbound HTTPS to the trusted issuer's discovery, token and signing-key endpoints. A VM without an external address may use [Cloud NAT](https://docs.cloud.google.com/nat/docs/overview) or your organization's approved egress path. Browser clients must be able to reach both the provider and the gateway callback. Workers remain on the Macs.

## Verify before enabling team access

Run `pnpm test:fleet:web` from the repository root with OpenSSL and a supported Chromium browser installed. The browser test uses loopback HTTPS, signed test issuers and a disposable coordinator. It exercises both sign-in choices, access levels, a live rerun, outage handling, expiry and automated accessibility checks. Verify the real deployment separately.

- From an allowed client, check `curl --fail https://qa.example.test/health` for `{"ok":true}`. This checks the gateway process. Confirm actual coordinator access after login.
- In a private browser window, confirm a signed-out `GET /api/status` is denied. Check a user outside the access rules, a viewer and an operator separately. Verify that reloading preserves the session and that signing out closes access.
- Run an offline rehearsal or a reviewed smoke test. Check that new worker activity reaches the browser without reloading and that a viewer cannot trigger a rerun. Test an operator rerun only on a plan safe to repeat. A rerun executes the entire original selection with the pinned build, creates a linked run and preserves the original verdict. Repeated requests for the same source point at the same successor. To run again, use the latest run.
- If progress stops, check proxy buffering and the `/api/live` connection. If login fails, check the exact issuer, registered callback, client authentication method, group scopes and verified claims. Avoid sharing cookies, callback parameters or tokens in support tickets.
