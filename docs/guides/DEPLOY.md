# Deploy the public read-only demo

Gives judges a link to try OBSIDIAN without cloning anything. The hosted copy is **read-only**: it serves the bundled traces (and any real QNX captures you ship in the image), and refuses uploads and deletes. That way nobody's trace data is stored on it.

## What you need

- A small Ubuntu **24.04** VPS: 1 vCPU, 1 GB RAM is enough. No nested virtualization needed; this only runs Node.
- A domain or subdomain with an A/AAAA record pointing at the VPS.
- SSH access with a **key** (don't use passwords, and never paste credentials into chat).

## Install (Docker + Caddy, about 5 minutes)

```sh
ssh you@your-vps
git clone <your public repo url> qnx-obsidian && cd qnx-obsidian
sudo ./deploy/install.sh demo.yourdomain.com
```

The script:
1. installs `docker.io`, `caddy` and `ufw` from Ubuntu's own repositories;
2. opens only SSH, 80 and 443;
3. builds the image and runs it on `127.0.0.1:8787` with a read-only root filesystem, all capabilities dropped, and memory and PID limits;
4. writes the Caddy config, which gets and renews the HTTPS certificate automatically.

Re-run the same command after `git pull` to update.

## Without Docker

Install Node 24, then:

```sh
sudo mkdir -p /opt/qnx-obsidian && sudo cp -r . /opt/qnx-obsidian && cd /opt/qnx-obsidian
pnpm install && pnpm build:web
sudo cp deploy/obsidian.service /etc/systemd/system/ && sudo systemctl enable --now obsidian
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # edit the domain first
sudo systemctl reload caddy
```

The systemd unit runs as a dynamic user with `ProtectSystem=strict` and only `/var/lib/obsidian` writable.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `OBSIDIAN_READONLY` | `1` in the image | Refuse POST/DELETE with `403 read-only` |
| `OBSIDIAN_RATE_LIMIT` | 240/min in read-only mode, otherwise off | Per-client request limit on `/api/*` (`429` + `Retry-After`) |
| `OBSIDIAN_TRUST_PROXY` | `1` in the image | Read the client address from `X-Forwarded-For` (only behind your own proxy) |
| `OBSIDIAN_API_TOKEN` | unset | Require `Authorization: Bearer …` on `/api/*` |
| `OBSIDIAN_DATA_DIR` | `/data` in the image | Where traces and analyses are stored |
| `OBSIDIAN_HOST` / `PORT` | `127.0.0.1` / `8787` | Listen address |

Every response carries a strict Content-Security-Policy (`script-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `nosniff`.

## Shipping real QNX captures in the demo

Put the `.txt` files in `examples/traces/` and they can be added as additional seeded samples (planned once real captures exist). Each one keeps its provenance label.

## Check it

```sh
curl -s https://demo.yourdomain.com/api/health
# {"ok":true,"version":"0.1.0","traces":2,"auth":false,"readOnly":true}
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://demo.yourdomain.com/api/traces   # 403
```
