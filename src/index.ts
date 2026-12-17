import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import metadata from "../package.json" with { type: "json" };
import { configuration, StartupError } from "./config.ts";
import { robot } from "./robot.ts";

async function main() {
  const config = configuration(process.env);
  const target = await robot(config);
  const server = new Server({ name: "robo-infra-mcp", version: metadata.version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: target.tools }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }, extra) =>
    target.call(params.name, params.arguments ?? {}, String(extra.requestId), extra.signal));
  server.onclose = target.close;
  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  console.error("Cannot start robo-infra-mcp.", error instanceof StartupError ? error.message : "Check local RUA settings.");
  process.exitCode = 1;
});
