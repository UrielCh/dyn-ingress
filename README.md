# dyn-ingress

`dyn-ingress` is a lightweight Kubernetes controller (powered by [Bun](https://bun.sh)) that solves two common Kubernetes operational problems:

1. **Pod node labeling**: automatically patches each pod with a label containing its scheduled Kubernetes node name (`spec.nodeName`).
2. **Dynamic per-node Ingress routing**: automatically creates per-node `Service` resources and updates an existing `Ingress` so you can address individual pods of a `DaemonSet`, `Deployment`, or `StatefulSet` directly by node name — plus exposes a built-in HTTP discovery endpoint listing all active routes and nodes.

Docker image (multi-arch `linux/amd64` & `linux/arm64`): **`urielch/dyn-ingress:latest`**

---

## How It Works

1. Watches `Pods`, `Services`, and `Ingresses` in all configured namespaces via the Kubernetes API.
2. When a matching pod is scheduled and becomes `Ready`:
   - Patches the pod with `<LABEL.nodename>=<nodeName>` (using JSON Patch).
   - Creates a `Service` (`<name>-service-<nodeName>`) selecting both your configured workload selector and `<LABEL.nodename>=<nodeName>`.
   - Adds a `Prefix` rule to the managed `Ingress` mapping `<prefix>` (with `NODENAME` replaced by the actual node name) to that per-node `Service`.
3. When a pod is deleted or becomes unready, removes its route from the `Ingress` and deletes its per-node `Service`.
4. Optionally creates its own discovery `Service` (`dynx-<value>-service` via `SELF_SELECTOR`) and registers `Exact` routes on the `Ingress` so clients can query the live list of available nodes over HTTP.

---

## Configuration (Environment Variables)

All configuration is passed via environment variables. See [config.sample.txt](config.sample.txt) for a complete example.

### Global Options

| Variable | Default | Description |
| --- | --- | --- |
| `NAMESPACE` | _(none)_ | Namespace to watch. Required in labeling-only mode; namespaces referenced by `INGRESS.*` variables are watched automatically. |
| `LABEL.all` | _(unset)_ | Set to any non-empty value (e.g. `"1"`) to label **all** pods in watched namespaces, not only pods matching an Ingress route set. |
| `LABEL.nodename` (or `LABEL_NODE_NAME`) | `nodename` | Label key written to pods with their `spec.nodeName`. |
| `HTTP_PORT` | `8080` | Port for the built-in HTTP discovery server. |
| `SELF_SELECTOR` | _(none)_ | Pod selector for `dyn-ingress` itself (e.g. `app=dyn-ingress`). When set, creates a `dynx-<value>-service` `Service` and adds `Exact` discovery routes to managed Ingresses. |

### Ingress Route Options

Configure one or more route sets per Ingress using indexed keys (`1`, `2`, `3`, ...):

| Variable | Required | Description |
| --- | --- | --- |
| `INGRESS.<namespace>.<ingressName>.host` | No | Virtual host to match in `spec.rules[].host` (defaults to `""`). |
| `INGRESS.<namespace>.<ingressName>.<id>.name` | Yes | Workload name prefix matched against `pod.metadata.generateName` (`<name>-`). |
| `INGRESS.<namespace>.<ingressName>.<id>.selector` | Yes | Pod selector in `key=value` format (e.g. `app=my-deployment`). |
| `INGRESS.<namespace>.<ingressName>.<id>.prefix` | Yes | Path prefix starting with `/`, using `NODENAME` as placeholder (e.g. `/stuff/NODENAME`). |
| `INGRESS.<namespace>.<ingressName>.<id>.port` | Yes | Service port (`1`–`65535`). |
| `INGRESS.<namespace>.<ingressName>.<id>.targetPort` | No | Container target port (`1`–`65535`). Defaults to `port`. |

---

## HTTP Discovery Server

`dyn-ingress` serves a lightweight HTTP endpoint on `HTTP_PORT` (default `8080`):

- `GET /` — returns all configured dynamic route base prefixes and any other detected Ingress service paths in watched namespaces (e.g. `["/remote/", "/dozzle"]`).
- `GET <prefixBase>` (with or without trailing `/`, e.g. `/remote` or `/remote/`) — returns the list of active node names with ready pods for that route set.

Content negotiation via the `Accept` header:
- **API / curl** (default): returns `application/json`.
- **Browser** (`Accept: text/html...`): returns an HTML page with clickable links to each dynamic route, detected Ingress service, or node — along with container image name and version badges resolved from backing pods.

When `SELF_SELECTOR` is configured, `dyn-ingress` automatically adds `Exact` routes for `<prefixBase>` and `<prefixBase>` without trailing slash on the managed Ingress, pointing to `dynx-<value>-service`.

---

## Usage Examples

### 1. Pod Node-Labeling Only

Use this minimal configuration if you only want to tag every pod in a namespace with its node name:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: dyn-ingress
  namespace: default
spec:
  serviceAccountName: dyn-ingress-account
  containers:
    - name: dyn-ingress
      image: urielch/dyn-ingress:latest
      env:
        - name: LABEL.all
          value: "1"
        - name: LABEL.nodename
          value: "nodename"
        - name: NAMESPACE
          value: "default"
```

### 2. Dynamic Ingress Routing (K3s / Traefik Sample)

This setup routes `http://<cluster>/stuff/<nodename>/<path>` directly to `http://<podIP>:8080/<path>`:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: dyn-ingress
  namespace: default
spec:
  serviceAccountName: dyn-ingress-account
  containers:
    - name: dyn-ingress
      image: urielch/dyn-ingress:latest
      env:
        - name: HTTP_PORT
          value: "8080"
        - name: INGRESS.default.my-ingress.host
          value: ""
        - name: INGRESS.default.my-ingress.1.name
          value: "my-deployment"
        - name: INGRESS.default.my-ingress.1.selector
          value: "app=my-deployment"
        - name: INGRESS.default.my-ingress.1.prefix
          value: "/stuff/NODENAME"
        - name: INGRESS.default.my-ingress.1.port
          value: "8080"
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-ingress
  namespace: default
  annotations:
    traefik.ingress.kubernetes.io/router.middlewares: default-strip-prefix@kubernetescrd
spec:
  ingressClassName: traefik
  rules:
    - http:
        paths:
          - path: /dummy
            pathType: Prefix
            backend:
              service:
                name: non-existing-service
                port:
                  number: 80
```

### 3. Full Deployment with RBAC and Traefik Middleware

```yaml
# Middleware to strip the first two path segments (e.g. /stuff/<nodename>/foo -> /foo)
apiVersion: traefik.io/v1alpha1
kind: Middleware
metadata:
  name: strip-prefix
  namespace: default
spec:
  replacePathRegex:
    regex: ^/[^/]+/[^/]+/?(.*)
    replacement: /$1
---
# Managed Ingress with a static /list endpoint pointing to dyn-ingress
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: my-ingress
  namespace: default
  annotations:
    traefik.ingress.kubernetes.io/router.middlewares: default-strip-prefix@kubernetescrd
spec:
  ingressClassName: traefik
  rules:
    - http:
        paths:
          - path: /list
            pathType: Exact
            backend:
              service:
                name: dyn-ingress-service
                port:
                  number: 8080
---
# ServiceAccount & RBAC permissions
apiVersion: v1
kind: ServiceAccount
metadata:
  name: dyn-ingress-account
  namespace: default
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: dyn-ingress-account
  namespace: default
rules:
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "watch", "list", "patch"]
  - apiGroups: [""]
    resources: ["services"]
    verbs: ["get", "watch", "list", "create", "delete", "update"]
  - apiGroups: ["networking.k8s.io"]
    resources: ["ingresses"]
    verbs: ["get", "watch", "list", "update"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: dyn-ingress-account
  namespace: default
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: dyn-ingress-account
subjects:
  - kind: ServiceAccount
    name: dyn-ingress-account
    namespace: default
---
# dyn-ingress Deployment
apiVersion: apps/v1
kind: Deployment
metadata:
  name: dyn-ingress
  namespace: default
  labels:
    app: dyn-ingress
spec:
  replicas: 1
  selector:
    matchLabels:
      app: dyn-ingress
  template:
    metadata:
      labels:
        app: dyn-ingress
    spec:
      serviceAccountName: dyn-ingress-account
      containers:
        - name: dyn-ingress
          image: urielch/dyn-ingress:latest
          imagePullPolicy: Always
          resources:
            limits:
              memory: 128Mi
              cpu: "0.2"
          ports:
            - containerPort: 8080
          env:
            - name: HTTP_PORT
              value: "8080"
            - name: SELF_SELECTOR
              value: "app=dyn-ingress"
            - name: INGRESS.default.my-ingress.host
              value: ""
            - name: INGRESS.default.my-ingress.1.name
              value: "my-deployment"
            - name: INGRESS.default.my-ingress.1.selector
              value: "app=my-deployment"
            - name: INGRESS.default.my-ingress.1.prefix
              value: "/stuff/NODENAME"
            - name: INGRESS.default.my-ingress.1.port
              value: "8080"
---
# Service exposing the dyn-ingress discovery HTTP server
apiVersion: v1
kind: Service
metadata:
  name: dyn-ingress-service
  namespace: default
spec:
  type: ClusterIP
  selector:
    app: dyn-ingress
  ports:
    - protocol: TCP
      port: 8080
      targetPort: 8080
```

---

## Development

Requires [Bun](https://bun.sh) `>= 1.0`.

```bash
# Install dependencies
bun install

# Run locally (uses KUBECONFIG, ~/.kube/config, or in-cluster config)
bun run dev

# Typecheck
bun run typecheck

# Run tests
bun test

# Bundle for Bun
bun run build
```

### Building & Publishing the Docker Image

The `Dockerfile` uses multi-stage `oven/bun:1-alpine` builds and runs as the non-root `bun` user.

```bash
# Local build
bun run docker:build

# Multi-arch build and push to Docker Hub (linux/amd64, linux/arm64)
bun run docker:buildx
```

---

## Roadmap

- Publish a Helm chart.
- Add a Prometheus metrics endpoint.
