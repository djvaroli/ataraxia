# Ataraxia deployment

The plan for running Ataraxia on a small VM and reading it on a phone, so that only
the owner can reach the app or the machine. This is the L06 design; the step-by-step
runbook is completed when L06 is implemented. Nothing here is provisioned yet.
[Backups](#backups) already work for the app on the owner's own computer.

## Shape

- One small Linux VM (Ubuntu 24.04 LTS, 2 GB RAM, or 1 GB with swap) running Docker
  Engine and the Compose stack from this repository. Image builds and the Claude CLI
  need the headroom.
- **No public inbound ports.** The VM joins the owner's Tailscale network, which
  needs no open ports. The phone uses the Tailscale app.
- `tailscale serve` provides HTTPS at `https://<machine>.<tailnet>.ts.net` with a
  valid certificate and forwards to nginx on `127.0.0.1:8080`.
- Firebase sign-in on top: even someone on the tailnet needs the owner's password.
  Add the `ts.net` hostname to Firebase's authorized domains.

Two independent locks (network membership and Firebase identity) protect the data,
and the machine has no internet-facing service to attack. Public HTTPS with a domain
and Caddy is a possible later alternative; it would add a public attack surface and
is not the default.

## Hardening checklist

1. Create a non-root user with sudo; install the owner's SSH public key.
2. In `/etc/ssh/sshd_config`: `PasswordAuthentication no`, `PermitRootLogin no`,
   `KbdInteractiveAuthentication no`. Restart sshd and confirm key login works in a
   second session before closing the first.
3. Enable `unattended-upgrades` for security updates.
4. Install Docker Engine from Docker's apt repository and Tailscale from its repository.
5. `tailscale up`, enable MagicDNS and HTTPS certificates in the Tailscale admin console,
   then `tailscale serve --bg 8080`.
6. Close public SSH: in the provider's firewall remove the inbound SSH rule (and all
   others), and SSH over the tailnet instead. Keep the provider's web console as the
   recovery path.
7. `ufw default deny incoming`, `ufw allow in on tailscale0`, `ufw enable`. Docker's
   published ports bypass ufw, which is why the Compose file binds nginx to `127.0.0.1`
   only; keep it that way.
8. Do not add users to the `docker` group other than the owner; it is root-equivalent.

## Configuration

`.env` on the VM, `chmod 600`, never committed:

| Variable | Value |
| --- | --- |
| `ATARAXIA_AUTH_MODE` | `firebase` |
| `ATARAXIA_FIREBASE_PROJECT_ID` | The dedicated Firebase project |
| `ATARAXIA_OWNER_UID` | UID of the manually created account |
| `ATARAXIA_FIREBASE_API_KEY`, `ATARAXIA_FIREBASE_AUTH_DOMAIN`, `ATARAXIA_FIREBASE_APP_ID` | Firebase web app configuration (public values) |
| `CLAUDE_CODE_OAUTH_TOKEN` | Optional; see [logging in](lessons.md#logging-in) |

Start with `docker compose up --build --detach --wait`, then log the worker in to
Claude. Never add `compose.dev.yaml` on the VM: it switches to local mode without
sign-in (the API refuses forwarded requests in that mode, but do not rely on it).

## Backups

Lessons can be written again; notes cannot. So copies of the database are kept outside the
Docker volume, each for 30 days. None is made by itself until the
[schedule](#every-day-on-macos) is installed. Both tools below need only Docker and
Python 3, have `--help`, and exit 1 with the reason when something fails.

### Make a copy

```sh
python3 scripts/backup.py data/backups
```

The app must be running. The tool has it write a copy with SQLite's online backup, checks
the copy (integrity, schema version, row counts), and names it `ataraxia-<UTC time>.db`
only when it is good. Then it removes copies older than 30 days, except any that holds
more lessons or events than the new one: the app never deletes those, so that copy has
something the new one lost.

A copy holds everything except `.env` and the Claude login. Only your user can read it,
but it is not encrypted. A note you delete stays in the older copies until they expire.

### Put a copy back

```sh
python3 scripts/restore.py data/backups/ataraxia-2026-12-28T200000Z.db --project ataraxia --dry-run
python3 scripts/restore.py data/backups/ataraxia-2026-12-28T200000Z.db --project ataraxia
```

The dry run checks the copy, has the app's own code open and upgrade it in a throwaway
container, and shows what the app holds now and what the copy would bring. The second
command does the same, then stops the app, changes the database, starts the app again,
and compares the row counts. The database from before is kept beside the copy as
`ataraxia-<UTC time>-before-restore.db`; to undo the restore, put that one back. If you
interrupt the command, the app starts again with one of the two databases, and the earlier
one may still be in the volume, in `/data/backups`.

On a new computer, start the app first, then restore into it.

### Every day, on macOS

`infra/local.ataraxia.backup.plist` makes a copy at noon, or when the Mac wakes if it
slept at noon, and at every login. If Docker or the app is not running, it waits for them
for up to ten hours. When a copy cannot be made it shows a notification; the reason is in
`~/Library/Logs/ataraxia-backup.log`.

macOS keeps background programs out of folders such as Desktop, so the schedule runs its
own copy of the tool. To install it:

```sh
mkdir -p ~/Library/Application\ Support/Ataraxia ~/Library/LaunchAgents
cp scripts/backup.py ~/Library/Application\ Support/Ataraxia/
cp infra/local.ataraxia.backup.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.ataraxia.backup.plist
```

The last command also makes the first copy. Copies go to
`~/Library/Application Support/Ataraxia/backups`; for another folder, change the
`copies=` line in the installed file before that command. A folder that is synced, for
example `$HOME/Library/Mobile Documents/com~apple~CloudDocs/Ataraxia` in iCloud Drive,
also covers losing the Mac, and puts your notes, readable, in that account. macOS may ask
once whether the schedule may use it. Check that the first copy arrived; if it did not,
the log says why.

To uninstall it, or before installing a changed version (the copies stay):

```sh
launchctl bootout gui/$(id -u)/local.ataraxia.backup
rm ~/Library/LaunchAgents/local.ataraxia.backup.plist
```

### Try a restore

Do this after changing the tools: put a real copy into an empty app with its own name and
port, look at it, and remove it again. Without `ATARAXIA_GENERATOR=fake` the trial app
would write lessons on your Claude subscription.

```sh
ATARAXIA_HTTP_PORT=8099 ATARAXIA_GENERATOR=fake docker compose -p ataraxia-trial -f compose.yaml -f compose.dev.yaml up --build --detach --wait
python3 scripts/restore.py data/backups/ataraxia-2026-12-28T200000Z.db --project ataraxia-trial
open http://localhost:8099
docker compose -p ataraxia-trial -f compose.yaml -f compose.dev.yaml down --volumes --rmi local
```

### On the VM

The same tools work there with a daily timer, and a copy also moves local history to the
VM. Copies must then leave the VM too: to a private cloud bucket with a dedicated
write-only credential, or over Tailscale to another of the owner's machines.

## Updating

`git pull`, then `docker compose up --build --detach --wait`. Migrations run at API
start. Take a backup first when a release changes the schema.
