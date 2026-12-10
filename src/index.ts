import { KubeConfig } from "@kubernetes/client-node";
import { Config } from "./config";
import { WebServer } from "./WebServer";

class IngressUpdater {
  public readonly kubeconfig: KubeConfig;
  public readonly config: Config;
  private webserver: WebServer | null = null;

  constructor() {
    this.kubeconfig = new KubeConfig();
    this.kubeconfig.loadFromDefault();
    this.config = new Config(this.kubeconfig);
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
    this.config.watchPods();

    this.webserver = new WebServer(this.config);
    this.webserver.start();
  }

  public stop(): void {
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
