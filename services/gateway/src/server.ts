import { createGatewayApp } from "./app.js";
import { loadGatewayConfig } from "./config.js";

const config = loadGatewayConfig();
const { app, ledger } = createGatewayApp({ config });

const server = app.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      event: "ALGORAND_PAY_GATEWAY_STARTED",
      host: config.host,
      port: config.port,
      primaryIndexerUrl: config.primaryIndexerUrl,
      fallbackIndexerUrl: config.fallbackIndexerUrl,
    }),
  );
});

const shutdown = () => {
  server.close(() => {
    ledger.close();
    process.exit(0);
  });
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
