## Summary

<!-- Describe what this change does and why it is needed. -->

## Type of Change

- [ ] Bug fix
- [ ] New feature
- [ ] Security / reliability hardening
- [ ] Infrastructure / CI / deployment
- [ ] Documentation update

## Verification Checklist

- [ ] Backend Jest suite (`cd backend && npm test -- --no-coverage`) passes
- [ ] Backend replica-set integration suite (`cd backend && npm run test:integration -- --no-coverage`) passes
- [ ] Frontend Vitest suite & production build (`cd frontend && npm test && npm run build`) pass
- [ ] Cloudflare Cron Worker suite (`cd infrastructure/cloudflare-monitor && npm test`) passes
- [ ] No `.env`, credentials, or private keys are included in this PR
- [ ] Relevant documentation under `docs/` or `README.md` is updated if behavior changed
