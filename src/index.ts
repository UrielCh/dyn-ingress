import { Config } from "./config";
import { K8sClient } from "./k8s";
import { WebServer } from "./WebServer";

class IngressUpdater {
  public readonly k8s: K8sClient;
  public readonly config: Config;
  private webserver: WebServer | null = null;

  constructor() {
    this.k8s = K8sClient.fromDefault();
    this.config = new Config(this.k8s);
  }

  public async start(): Promise<void> {
    try {
      await this.config.init();
    } catch (error: unknown) {
      if (error instanceof Error) {
        console.error(error.message);
        console.error(error.stack);
      } else {
        console.error(error);
      }
    }

    this.config.watchIngresses();
    this.config.watchServices();
    this.config.watchPods();

    this.webserver = new WebServer(this.config);
    this.webserver.start();
  }

  public stop(): void {
    this.config.stop();
    this.webserver?.stop();
  }
}

const updater = new IngressUpdater();

const shutdown = (): void => {
  updater.stop();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

void updater.start();
