# AWS EC2 Deployment & Operations Guide — EXAMGUARD AI

## 1. Recommended AWS Resource Sizing & Cost Estimate
- **Compute**: AWS EC2 `t3.medium` (2 vCPU, 4 GB RAM) running Ubuntu 24.04 LTS — ~$30/month (or `t3.small` ~$15/month for hackathon demo).
- **Storage**: 30 GB `gp3` EBS volume (persistent PostgreSQL + Prometheus metrics + backups) — ~$2.40/month.
- **Networking / TLS**: AWS Elastic IP + Let's Encrypt Certbot TLS (or AWS Application Load Balancer with ACM).
- **Estimated Total Operating Cost**: ~$18–$35/month.

## 2. EC2 Security Group (Firewall Rules)
| Port | Protocol | Source | Purpose |
|------|----------|--------|---------|
| 22 | TCP | Admin IP Only (`x.x.x.x/32`) | SSH administration |
| 80 | TCP | `0.0.0.0/0` | HTTP (redirect to HTTPS) |
| 443 | TCP | `0.0.0.0/0` | HTTPS Student Portal & Admin Console |
| 5432 / 9090 / 3000 | TCP | **BLOCKED PUBLICLY** | Internal Docker network only |

## 3. Deployment Steps on AWS EC2
1. Install Docker Engine & Docker Compose plugin on Ubuntu 24.04.
2. Clone repository and create `.env` from `.env.example` (set `GEMINI_API_KEY`, `SESSION_SECRET`, `ADMIN_PASSCODE`).
3. Start stack:
   ```bash
   docker compose -f infrastructure/docker/docker-compose.yml up -d --build
   ```
4. Enable HTTPS using Certbot (`certbot --nginx -d results.yourdomain.edu`).
5. Schedule automated nightly EBS snapshots + `pg_dump` backups to an encrypted private S3 bucket.
