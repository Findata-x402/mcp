/**
 * The wallet balance (src/balance.ts): a real viem eth_call against a local
 * fake Base node — the request names Circle's USDC and balanceOf(wallet), the
 * answer is decoded as atomic USDC.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";

import { makeBalanceReader } from "../src/balance.js";
import { USDC } from "../src/policy.js";

const WALLET = "0x4DF68dAAF241F8Bfc01Ae4A529b345775f036c31";
const calls: Array<{ method: string; params: any[] }> = [];
let url: string;
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const rpc = JSON.parse(body);
    calls.push({ method: rpc.method, params: rpc.params });
    res.writeHead(200, { "content-type": "application/json" });
    // 12.5 USDC = 12_500_000 atomic units
    res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: `0x${(12_500_000).toString(16).padStart(64, "0")}` }));
  });
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

it("balanceOf(wallet) on the network's USDC, decoded", async () => {
  const read = makeBalanceReader({ network: "eip155:8453", rpcUrl: url });
  expect(await read(WALLET)).toBe(12_500_000n);
  expect(calls).toHaveLength(1);
  expect(calls[0].method).toBe("eth_call");
  const [{ to, data }] = calls[0].params;
  expect(to.toLowerCase()).toBe(USDC["eip155:8453"].toLowerCase());
  expect(data).toBe(`0x70a08231${WALLET.slice(2).toLowerCase().padStart(64, "0")}`); // balanceOf(address)
});

it("an unreachable node rejects (the wallet tool reports it)", async () => {
  const read = makeBalanceReader({ network: "eip155:8453", rpcUrl: "http://127.0.0.1:1" });
  await expect(read(WALLET)).rejects.toThrow();
});
