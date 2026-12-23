# Runbook: certificate expires in under 14 days

Alert: `CalcCertificateExpiring`. Renewal is automatic (doc 20 §7), so this means renewal is failing.

## Check

1. Profile S: Caddy logs, `docker compose -p calc-v2 logs edge | grep -i -E 'acme|certificate'`. ACME needs port 80 or 443 reachable from the internet and DNS pointing at the host.
2. M and L: the certificate manager of the load balancer.
3. The certificate actually served: `openssl s_client -connect <host>:443 -servername <host> </dev/null 2>/dev/null | openssl x509 -noout -enddate`.

## Act

- Fix reachability or DNS, then restart the edge to retry (`docker compose -p calc-v2 restart edge` in S).
- An installation with `SITE_TLS=internal` uses a private certificate; renew per its own CA.

## Close

The served certificate is valid for more than 30 days.
