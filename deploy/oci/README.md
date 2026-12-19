# Oracle Cloud deployment runbook

This directory prepares the production API ingress for the OCI VM. The web dashboard stays on Cloudflare Pages; Supabase remains the authentication and PostgreSQL service. Do not deploy the dashboard container in production.

## OCI VM

- Prefer an Always Free-eligible Ampere A1 Flex shape only when the OCI console confirms capacity and zero cost for the selected region and configuration. A practical target is 4 OCPUs and 24 GB RAM if OCI marks it Always Free eligible. Availability is not guaranteed.
- Use a current Ubuntu LTS ARM64 image, encrypted boot volume, and a reserved public IPv4 address.
- In the OCI VCN security list or network security group, allow inbound TCP 80 and 443. Allow TCP 22 only from the administrator's current trusted public IP. Do not allow inbound 8080, 8090, 5432, or RTSP ports.
- Apply equivalent host firewall rules. Keep the OS and Docker packages updated.

## DNS and TLS

After the VM and reserved public IP exist, create this Cloudflare DNS record:

- Type: A
- Name: `api.melyqraguard`
- Content: the OCI reserved public IPv4 address
- Proxy: DNS only during initial certificate issuance

The Caddy service in `docker-compose.yml` obtains and renews a public TLS certificate automatically. After HTTPS is confirmed, Cloudflare proxying may be enabled and SSL/TLS mode set to **Full (strict)**. Do not create this DNS record with a placeholder address.

## Prepare the VM

Connect over SSH as the Ubuntu image's default administrator and install Docker Engine plus the Compose v2 plugin using Docker's official Ubuntu instructions. Then:

```bash
sudo apt-get update
sudo apt-get install -y git
git clone https://github.com/blue-sagan/melyqra.git
cd melyqra
```

After PR #24 is merged, use the `main` branch. Create the server environment file from the checked-in template:

```bash
cp .env.example .env
chmod 600 .env
nano .env
```

Set production values before starting containers:

- `APP_ENV=production`
- `CORS_ALLOWED_ORIGINS=https://melyqraguard.melyqratech.site`
- `API_PUBLIC_URL=https://api.melyqraguard.melyqratech.site`
- `DATABASE_URL` and `ESCALATOR_DATABASE_URL` to the Supabase PostgreSQL connection string with SSL required
- `SUPABASE_URL` and the public `SUPABASE_PUBLISHABLE_KEY`
- Unique random `BOOTSTRAP_TOKEN`, `FIELD_ENCRYPTION_KEY` (64 hex characters), and `INFERENCE_API_TOKEN`
- Notification secrets only for channels that have been configured and approved

Never copy `.env` into Git, Pages variables, Android resources, or a client device. Keep the database password and all server-side credentials on the OCI VM only.

## Build and start

From the repository root:

```bash
docker compose -f docker-compose.yml -f deploy/oci/docker-compose.yml up -d --build inference api escalator caddy
docker compose -f docker-compose.yml -f deploy/oci/docker-compose.yml ps
docker compose -f docker-compose.yml -f deploy/oci/docker-compose.yml logs --tail=100 api caddy
```

The API is reachable publicly only through Caddy on ports 80/443. The OCI security list and host firewall must block direct public access to port 8080. Inference stays on the private Compose network.

Verify:

```bash
curl --fail https://api.melyqraguard.melyqratech.site/health
```

Then configure Cloudflare Pages production variable `VITE_API_BASE_URL` and Android release property `GUARD_API_BASE_URL` to `https://api.melyqraguard.melyqratech.site`. Enable production Pages deployment only after authenticated onboarding, tenant-scoped API calls, evidence retrieval, and the escalation worker have passed smoke tests.

## Model and privacy gate

The inference service can start without model files, but readiness for analytics must remain unavailable until operator-supplied ONNX models and their matching commercial-use license manifests are installed and accepted. Do not test attendance using real staff biometrics until the required Kenyan privacy impact assessment, lawful-basis review, notices, retention controls, and ODPC obligations are complete.
