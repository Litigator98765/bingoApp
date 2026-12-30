# Bingo 2027 on AWS

Live at **https://bingo-goals.com**. Everything is in one AWS account (ID kept in `DEPLOY.local.md`, which is not committed), region **us-east-2 (Ohio)**, unless noted.

## What's running

| Piece | Name / value | Cost |
|---|---|---|
| Domain (Route 53, us-east-1) | `bingo-goals.com`, auto-renew on, privacy on | ~$15/year |
| DNS zone | hosted zone for the domain; `A` records for `@` and `www` → static IP, plus SES DKIM and DMARC records | $0.50/month |
| Server (Lightsail) | `bingo`, Ubuntu 24.04, `micro_3_0` (1 GB RAM, 40 GB disk), us-east-2a, 1 GB swap | $7/month |
| Static IP | `bingo-ip` (address in `DEPLOY.local.md`) | free while attached |
| Firewall | ports 22, 80, 443 | free |
| Email (SES) | domain identity `bingo-goals.com` (DKIM verified), sends from `noreply@bingo-goals.com` | ~$0.10 / 1,000 emails |
| App AWS user (IAM) | `bingo-app`, inline policy `bingo-app-minimal`: `ses:SendEmail` from `noreply@bingo-goals.com` only, `s3:PutObject` to the backup bucket only; inline policy `bingo-app-photos`: read, add and delete files in the photos bucket only | free |
| Billing alert (Budgets) | `bingo-monthly-15`: emails when actual charges pass $12 or the month is forecast to pass $15 | free |
| Goal photos (S3) | `<photos-bucket>`, private, encrypted; grows as needed. Versioned, so a deleted photo can be recovered for 30 days | ~$0.023/GB/month |
| Backups (S3) | `<backup-bucket>`, private, objects expire after 90 days | cents/month |

## On the server

| Path | What |
|---|---|
| `/opt/bingo` | app code (owned by system user `bingo`) |
| `/var/lib/bingo/bingo.db` | the database |
| `/etc/bingo.env` | settings and secrets (root-only, `600`): session secret, SES sender, `bingo-app` access key, backup and photos buckets |
| `/etc/systemd/system/bingo.service` | runs the app on `127.0.0.1:3000` |
| `/etc/caddy/Caddyfile` | HTTPS (Let's Encrypt, auto-renews) → app |
| `/usr/local/bin/bingo-backup` + `/etc/cron.d/bingo-backup` | nightly backup to S3 at 03:15 UTC |

Software: Node 20 (NodeSource), Caddy, sqlite3, AWS CLI (snap), unattended security upgrades.

SSH from this computer: `ssh -i ~/.ssh/bingo-lightsail ubuntu@bingo-goals.com`. The private key exists only on this computer, so back it up somewhere safe. If you lose it, you can still get in through the browser SSH button in the Lightsail console.

## Deploying changes

From the project folder on this computer:

```bash
deploy/push.sh
```

It runs the tests, copies the code (not your local database), runs `npm ci` on the server and restarts the app. It won't deploy if tests fail.

## Password-reset email (SES)

SES starts in "sandbox" mode, where it only sends to addresses verified in SES. Production access must be approved by AWS, under SES → Account dashboard. While in sandbox, "Forgot password" still shows the normal message, but the email isn't sent and the failure is logged (`journalctl -u bingo`).

## Abuse limits (in the app)

- Every API call: 300 per 5 minutes per IP (viewing and adding photos are counted separately)
- Photos: 400 per goal, 400 per card per day, 500 per login (their own card plus family cards; the site only mentions this once someone reaches it); 500 uploads per hour and 4,000 views per 5 minutes per IP
- Sign up, sign in, reset password: 20 per 15 minutes per IP; forgot password: 5 per 15 minutes per IP
- Joining a group: 10 tries per 15 minutes per IP, so invite codes can't be guessed
- Reset emails: 5 per account per hour and 100 per day for the whole site (override with `RESETS_PER_ACCOUNT_PER_HOUR` / `RESETS_PER_DAY` in `/etc/bingo.env`)
- Each person can create up to 20 groups
- A Content-Security-Policy header lets the browser run only this site's own scripts

## Logs and checks

```bash
ssh -i ~/.ssh/bingo-lightsail ubuntu@bingo-goals.com
journalctl -u bingo -f            # app
journalctl -u caddy -f            # HTTPS / proxy
sudo /usr/local/bin/bingo-backup  # run a backup now
```

```bash
aws s3 ls s3://<backup-bucket>/
```

## Goal photos

Photos are in the photos bucket (`PHOTOS_BUCKET` in `/etc/bingo.env`), not on the server's disk, so storage never fills up. They aren't part of the nightly backup: S3 keeps several copies itself, and versioning keeps deleted photos for 30 days. Each photo has a preview beside it, `<name>.small.jpg`, which the photo grid shows; tapping it opens the full photo. Photos added before Dec 30, 2026 have no preview, so the grid shows the full photo.

Without `PHOTOS_BUCKET` the app keeps photos in a `photos` folder next to the database, which is what local development uses.

## Database changes

The app updates the database layout by itself on startup; there's no separate migration step. Take a backup first (`sudo /usr/local/bin/bingo-backup`). The Dec 2026 "family cards" update rebuilt the `users` table; a copy from just before it is at `/var/lib/bingo/pre-family-cards.db` and can be deleted once you're happy.

## Restoring a backup

```bash
aws s3 cp s3://<backup-bucket>/bingo-YYYY-MM-DD.db.gz .
gunzip bingo-YYYY-MM-DD.db.gz
scp -i ~/.ssh/bingo-lightsail bingo-YYYY-MM-DD.db ubuntu@bingo-goals.com:/tmp/restore.db
ssh -i ~/.ssh/bingo-lightsail ubuntu@bingo-goals.com 'sudo systemctl stop bingo && sudo install -o bingo -g bingo -m 640 /tmp/restore.db /var/lib/bingo/bingo.db && sudo rm -f /var/lib/bingo/bingo.db-wal /var/lib/bingo/bingo.db-shm && sudo systemctl start bingo'
```

## Rebuilding from scratch

Create the resources in the table above, then on a fresh Ubuntu 24.04 server: install Node 20, Caddy, sqlite3 and `snap install aws-cli --classic`; create the `bingo` system user and `/var/lib/bingo`; copy `deploy/bingo.service` and `deploy/Caddyfile` into place; write `/etc/bingo.env` from `deploy/bingo.env.example`; then run `BINGO_HOST=ubuntu@<ip> deploy/push.sh` and install `deploy/backup.sh` as `/usr/local/bin/bingo-backup` with the cron line above.
