import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { VesselClient } from "vesselapi";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { registerVesselTools } from "../src/tools/vessels.js";

let requests: URL[];
let client: Client;
// Per-test overrides for the stubbed API response.
let responseStatus: number;
let responseHeaders: Record<string, string>;
let responseBody: unknown;

beforeEach(async () => {
  requests = [];
  responseStatus = 200;
  responseHeaders = {};
  responseBody = { vesselPosition: { mmsi: 123456789 } };
  const fetchStub: typeof fetch = async (input) => {
    requests.push(new URL(input instanceof Request ? input.url : String(input)));
    return new Response(JSON.stringify(responseBody), {
      status: responseStatus,
      headers: { "Content-Type": "application/json", ...responseHeaders },
    });
  };
  const vesselClient = new VesselClient("test-key", { fetch: fetchStub, maxRetries: 0 });
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerVesselTools(server, vesselClient);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
});

type TextContent = { type: string; text: string }[];

describe("get_vessel_position", () => {
  it("sends no satellite parameters to the API", async () => {
    const result = await client.callTool({ name: "get_vessel_position", arguments: { vesselId: "9074729" } });

    expect(result.isError).toBeFalsy();
    expect(requests).toHaveLength(1);
    const params = requests[0]!.searchParams;
    expect([...params.keys()]).toEqual(["filter.idType"]);
  });

  it("drops a sat argument from an older client instead of forwarding it", async () => {
    const result = await client.callTool({
      name: "get_vessel_position",
      arguments: { vesselId: "9074729", sat: true, satLookbackMinutes: 480, satMaxAgeMinutes: 15 },
    });

    expect(result.isError).toBeFalsy();
    expect(requests).toHaveLength(1);
    expect([...requests[0]!.searchParams.keys()]).toEqual(["filter.idType"]);
  });

  it("returns the response body alone", async () => {
    responseHeaders = { "X-Data-Source": "terrestrial", Warning: '299 - "ignored"' };
    const result = await client.callTool({ name: "get_vessel_position", arguments: { vesselId: "9074729" } });
    const content = result.content as TextContent;
    expect(content).toHaveLength(1);
    expect(JSON.parse(content[0]!.text)).toEqual({ vesselPosition: { mmsi: 123456789 } });
  });

  it("lists only vesselId and idType, with no satellite or credit wording", async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "get_vessel_position");
    const props = (tool?.inputSchema.properties ?? {}) as Record<string, { description?: string }>;
    expect(Object.keys(props).sort()).toEqual(["idType", "vesselId"]);
    const texts = [tool?.description ?? "", ...Object.values(props).map((p) => p.description ?? "")];
    for (const text of texts) expect(text).not.toMatch(/satellite|credit/i);
    expect(tool?.description).toContain("minutes_since_previous is not the age of this position");
  });
});

describe("rate limit errors", () => {
  it("tells the model not to call again", async () => {
    responseStatus = 429;
    responseBody = { error: { type: "rate_limit_error", message: "Rate limit exceeded", code: "rate_limit_exceeded" } };
    const result = await client.callTool({ name: "get_vessel", arguments: { vesselId: "9074729" } });
    expect(result.isError).toBe(true);
    const text = (result.content as TextContent)[0]!.text;
    expect(text).toContain("do not call the API again now");
    expect(text).not.toMatch(/retrying later may succeed/i);
  });
});
