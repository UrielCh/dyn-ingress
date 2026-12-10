# Changelog

## 2.0.0
- Replace Node.js, pnpm, and Webpack with Bun (`oven/bun:1-alpine` Docker image, `Bun.serve`, `Bun.sleep`, `bun build`, `bun test`).
- Upgrade `@kubernetes/client-node` to `2.x`, `typescript` to `7.x`, and `throttle-debounce` to `5.0.2`.
- Add support for `INGRESS.<namespace>.<ingressName>.host` virtual host configuration and `LABEL_NODE_NAME` alias.
- Fix `targetPort` validation and Service port mapping, `LABEL.all` pod-labeling condition, unclosed `<a>` tags and relative links in HTML responses, watch startup error handling, and graceful `SIGINT`/`SIGTERM` shutdown.
- Add unit and integration tests using `bun:test`.
- Update GitHub Actions workflow and documentation.

## 1.0.3
- Fix index pages and extract HTTP server into `WebServer`.
- Remove stray console logs.

## 1.0.2
- Fix HTML pages.

## 1.0.1
- Support multiple ports per pod.

## 1.0.0
- Initial release.
