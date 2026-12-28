# Run the coordinator on a private Google Cloud VM

Use this [deployment example](deploy/google-cloud/) when the Macs need a stable endpoint independent of a desktop session. For a single Mac or an offline trial, start with [the local coordinator](HOST.md). The VM runs the coordinator, NGINX and Cloud SQL Auth Proxy v2. The planner, GUI workers, verification phones and Relay app stay on your own machines.

```text
Macs and trusted CI → private HTTPS :443 → NGINX → 127.0.0.1:8790 Relay
                                                   ↓
                                 127.0.0.1:5433 Cloud SQL Auth Proxy
                                                   ↓
                                   Cloud SQL PostgreSQL (private IP)
```

This example targets **one Linux VM** and a dedicated database. It creates no resources. A VM outage stops service. See [recovery and multiple coordinators](HOST-STORAGE.md) before adding replicas.

To give colleagues a live dashboard with sign-in, [add Fleet Web on Compute Engine](HOST-WEB.md#google-cloud). Keep the coordinator private. Only the web gateway needs to serve browser requests.

## Check the release without cloud access

From the repository root on a build machine, use Node 24 or newer and the pnpm version pinned in the root package. Install on the deployment OS and architecture. Keep the workspace links intact. The service uses the TypeScript source and `tsx`, so include development dependencies.

```sh
pnpm --filter @relay/e2e... install --frozen-lockfile --ignore-scripts
cd packages/e2e
node --test deploy/google-cloud/pilot.test.mjs
```

All further shell examples start in `packages/e2e`. The pilot checks the templates and private credential files. With `initdb` and `pg_ctl` on PATH as a non-root user, it also starts temporary PostgreSQL on loopback, applies the example grants, starts the actual coordinator on an ephemeral port, checks five enrollments and viewer/operator permissions, then stops both processes. Require three passes and zero skips for this check.

### Optional HTTPS smoke test

Use an unprivileged account, OpenSSL 3 or newer on PATH and an absolute path to a trusted NGINX executable with the standard HTTP modules and TLS support. Omitting `RELAY_NGINX_BIN` skips the test.

```sh
RELAY_NGINX_BIN=/usr/sbin/nginx node --import tsx --test deploy/google-cloud/https.test.mjs
```

The test runs a private NGINX process with the deployment template on temporary loopback ports. It creates a short-lived CA and certificate in a temporary directory and supplies the CA only to test clients. It checks health, untrusted TLS rejection, client network restrictions, Relay credentials and a real CLI status request against a temporary SQLite coordinator. A simulated upstream then reads an entire POST and drops the response. The test requires HTTP 502, exactly one delivery and zero requests to a backup server.

Both tests leave system trust and existing services alone. Neither exercises Linux service supervision, Google IAM, Cloud SQL connectivity or a real Mac fleet.

## Prepare the network and identities

1. Use a dedicated Compute Engine VM without an external IP. Connect the lab over private routing or VPN. Point a private DNS name at the VM's internal IP. Permit inbound TCP 443 only from the lab and trusted CI ranges. Keep 8790 and 5433 on loopback. Keep untrusted users and test code off this VM.
2. Create a private-IP Cloud SQL PostgreSQL instance reachable from the VM's VPC. Enable the Cloud SQL Admin API. Attach a dedicated VM service account with `roles/cloudsql.client` in the database project, using the `cloud-platform` access scope. The proxy uses that identity without a key file. See [Google's connection guide](https://docs.cloud.google.com/sql/docs/postgres/connect-auth-proxy).
3. Provide access to Google APIs, for example through [Private Google Access](https://docs.cloud.google.com/vpc/docs/private-google-access). Allow outbound TCP 443 for the API and TCP 3307 to the database's private IP. The proxy encrypts the remote connection. Keep the plaintext application connection on this host. See [Cloud SQL Auth Proxy networking](https://docs.cloud.google.com/sql/docs/postgres/sql-proxy).
4. Supply a certificate matching the private DNS name. Distribute the issuing CA to the clients. For Node clients using a private CA, set [`NODE_EXTRA_CA_CERTS`](https://nodejs.org/api/cli.html#node_extra_ca_certsfile) to the absolute path of the trusted CA bundle before launching the process. Keep certificate and hostname verification enabled.

## Create the database and enrollment once

Use a trusted administrator session in `psql` on the new instance. Create the login directly in PostgreSQL so the coordinator avoids the elevated roles that [Cloud SQL can grant by default](https://docs.cloud.google.com/sql/docs/postgres/users). Set its password with [the interactive password command](https://www.postgresql.org/docs/current/app-psql.html). Run from a directory containing the reviewed [grants.sql](deploy/google-cloud/grants.sql).

```sql
\set ON_ERROR_STOP on
CREATE DATABASE relay ENCODING 'UTF8';
CREATE ROLE relay_host LOGIN;
\password relay_host
\connect relay
\i grants.sql
```

On the trusted enrollment machine, store the following as `database.json` in an owner-only directory outside the checkout. Use mode 0600. Replace the placeholder with the percent-encoded database password via your secret manager. Avoid secrets in commands, metadata, service units and logs. The proxy authenticates to Google while the dedicated login authenticates to PostgreSQL.

```json
{ "postgres": "postgresql://relay_host:REPLACE_ME@127.0.0.1:5433/relay?sslmode=disable" }
```

Choose the real private HTTPS origin, target and worker count. Use a new output directory. Review each worker's targets and [shared resource names](HOST.md#add-macs) before startup.

```sh
private="$HOME/.config/relay-enrollment"
origin=https://relay.qa.example.test
node --import tsx scripts/host.ts init --dir "$private/fleet" --workers 5 \
  --target macOS --url "$origin" --database "$private/database.json"
node --import tsx deploy/google-cloud/check.mjs bundle "$private/fleet/server.json" "$origin"
```

The offline check verifies the fixed database endpoint, private files, role tokens and matching client origins. Confirm DNS, routing and certificate ownership separately. Transfer files through your secret manager.

| Recipient                              | Private file                                                                                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coordinator service                    | `server.json` contains the database URL and every role token                                                                                             |
| Each GUI worker                        | Only its own `mac-N.json`                                                                                                                                |
| Relay app on a trusted workstation     | `viewer.json` by default, with `RELAY_FLEET_VIEWER` set to its absolute path in the local Relay server                                                   |
| Trusted planner or authorized operator | `operator.json` permits submissions, evidence access and changes. For local Relay controls, set only `RELAY_FLEET_OPERATOR` to this file's absolute path |

Keep private copies of the enrollment and database settings for recovery. Never regenerate credentials on service restart.

## Install and verify on the VM

- Install the reviewed workspace and dependencies at `/opt/relay`, read-only to both services. Use a current systemd Linux image with Node at `/usr/bin/node`, NGINX and a pinned, verified [Cloud SQL Auth Proxy v2](https://github.com/GoogleCloudPlatform/cloud-sql-proxy) at `/usr/local/bin/cloud-sql-proxy`. Check its help for `--run-connection-test`.
- Create separate non-login users and groups named `relay-host` and `relay-proxy`. Deliver a regular `/etc/relay-host/server.json` owned by `relay-host`, mode 0600, in a 0700 directory owned by that account. Keep the proxy user out of that directory. Review [systemd IP filtering](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html) on the image. Some kernels cannot enforce these extra restrictions.
- Install the [coordinator unit](deploy/google-cloud/relay-host.service) and [proxy unit](deploy/google-cloud/relay-cloud-sql.service) under `/etc/systemd/system` as root-owned files. Replace `PROJECT_ID:REGION:INSTANCE` in the proxy unit with one standard instance connection name. The preflight rejects placeholders, flags and connection overrides.
- Include [the NGINX server block](deploy/google-cloud/relay-host.nginx.conf) inside `http {}`. Replace the internal address, both DNS names, client CIDR and certificate paths. Restrict private key access. Remove default listeners on this dedicated VM. Disable request body and authorization logging throughout the path. Preserve [streaming and disabled upstream retries](https://nginx.org/en/docs/http/ngx_http_proxy_module.html), the 44 MiB body limit and [TLS settings](https://nginx.org/en/docs/http/ngx_http_ssl_module.html).

Run the following as an administrator after reviewing the installed files. Startup order alone does not establish readiness. A failed database open causes a delayed restart. Wait for the loopback health check to pass before serving traffic.

```sh
systemd-analyze verify /etc/systemd/system/relay-cloud-sql.service /etc/systemd/system/relay-host.service
nginx -t
systemctl daemon-reload
systemctl enable --now relay-cloud-sql.service relay-host.service
curl --fail --show-error --retry 12 --retry-connrefused --retry-delay 5 http://127.0.0.1:8790/health
```

Expect `{"ok":true}`. Start NGINX with `systemctl enable --now nginx` or reload its reviewed configuration if already running. From an allowed client with the deployed viewer file, verify the real origin and permissions before sending work.

```sh
curl --fail --show-error --cacert "$HOME/.config/relay/ca.pem" https://relay.qa.example.test/health
NODE_EXTRA_CA_CERTS="$HOME/.config/relay/ca.pem" node --import tsx scripts/host.ts status \
  --config "$HOME/.config/relay/viewer.json"
```

Verify `access` is `viewer` and the expected workers are enrolled. Check that requests without a token receive HTTP 401 on `POST /v1/status`. Confirm a disallowed client cannot reach the API.

Start with [one reviewed desktop smoke run](HOST.md#run-a-desktop-test-through-the-coordinator). Skip its local `init` and `serve` steps. Use the deployed client files and the same target on the planner and worker. The sample Electron project requires `desktop`, so include `--target desktop` during initial enrollment if using that project. Measure real worker capacity before enabling the schedule.

Monitor HTTPS health, missing scheduling windows, held workers, certificate expiry and database capacity. Pause submissions and drain active work before service changes. Test [backup and restore](HOST-STORAGE.md#back-up-and-restore) on an isolated empty database. If a restore may have lost launch history, stop all workers and verify external side effects before authorizing any replay.
