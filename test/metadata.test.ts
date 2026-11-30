/**
 * Release metadata stays consistent: the MCP Registry rejects a server.json
 * whose name differs from package.json's mcpName, and a description over
 * 100 characters.
 */

import { describe, expect, it } from "vitest";

import pkg from "../package.json" with { type: "json" };
import serverJson from "../server.json" with { type: "json" };
import { SERVER_NAME, SERVER_VERSION } from "../src/server.js";

describe("release metadata", () => {
  it("one version everywhere", () => {
    expect(SERVER_VERSION).toBe(pkg.version);
    expect(serverJson.version).toBe(pkg.version);
    expect(serverJson.packages[0].version).toBe(pkg.version);
  });

  it("the registry entry names this npm package", () => {
    expect(serverJson.name).toBe(pkg.mcpName);
    expect(serverJson.packages[0]).toMatchObject({ registryType: "npm", identifier: pkg.name, transport: { type: "stdio" } });
    expect(SERVER_NAME).toBe(pkg.name);
  });

  it("registry limits and links", () => {
    expect(serverJson.description.length).toBeLessThanOrEqual(100);
    expect(pkg.mcpName).toMatch(/^io\.github\.[A-Za-z0-9-]+\/[a-z0-9-]+$/);
    expect(pkg.repository.url).toContain(serverJson.repository.url.replace("https://", ""));
    expect(pkg.license).toBe("MIT");
  });

  it("the secret is declared secret", () => {
    const key = serverJson.packages[0].environmentVariables.find((v) => v.name === "FINDATA_WALLET_PRIVATE_KEY");
    expect(key).toMatchObject({ isSecret: true, isRequired: false });
  });

  it("every payment control is declared, none other secret", () => {
    const vars = serverJson.packages[0].environmentVariables;
    expect(vars.map((v) => v.name)).toEqual([
      "FINDATA_WALLET_PRIVATE_KEY",
      "FINDATA_PAYMENT_APPROVAL",
      "FINDATA_MAX_USD_PER_CALL",
      "FINDATA_MAX_USD_PER_SESSION",
      "FINDATA_MAX_USD_PER_DAY",
      "FINDATA_MAX_BRIEFS_PER_10_MIN",
    ]);
    expect(vars.filter((v) => "isSecret" in v && v.isSecret).map((v) => v.name)).toEqual(["FINDATA_WALLET_PRIVATE_KEY"]);
  });
});
