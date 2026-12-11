# Changelog

## 2.1.0
- Watch Kubernetes `Services` and all `Ingresses` in configured namespaces to automatically discover and link external cluster services (e.g. Dozzle) on `/` and `404` pages.
- Resolve container image names and versions from backing pods and display them as badges next to service, route, and node links in HTML discovery pages.
- Handle `DELETED` watch events for `Ingresses` and `Services`, and support virtual-host and TLS links for discovered Ingresses.

## 2.0.0
- Replace Node.js, pnpm, and Webpack with Bun (`oven/bun:1-alpine` Docker image, `Bun.serve`, `Bun.sleep`, `bun build`, `bun test`).
- Replace `@kubernetes/client-node` with a lightweight native Bun Kubernetes client (`fetch` + `Bun.YAML`), shrinking the production bundle from ~2.6 MB (943 modules) to ~41 KB (9 modules).
- Upgrade `typescript` to `7.x` and `throttle-debounce` to `5.0.2`.
- Improve HTML discovery pages with semantic header/footer, generator metadata, and automatic light/dark mode styling.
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
