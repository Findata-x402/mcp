/**
 * A local stand-in for the findata API, speaking x402 v2: free routes answer
 * JSON, paid routes answer 402 with a `payment-required` header, then 200 with a
 * `payment-response` header once a `payment-signature` header comes back.
 * Tests drive its behaviour through `state`.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const NETWORK = "eip155:8453";
export const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
export const PAY_TO = "0xfc74B2F43bfF045E1C507d56729bD38Ab4106ade";
/** The Solana option the API also offers: same price, another network, asset and address. */
export const SOLANA_ACCEPT = {
  scheme: "exact",
  network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  payTo: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  maxTimeoutSeconds: 300,
  extra: { feePayer: "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww" },
};

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");

export type FakeState = {
  /** atomic USDC per paid path (exact path + query) */
  prices: Record<string, string>;
  payTo: string;
  asset: string;
  /** "settle" (default), "reject" (402 again), "error" (500 after payment) */
  onPayment: "settle" | "reject" | "error";
  /** also offer Solana, listed BEFORE Base (the API lists it after): this server must pick Base whatever the order */
  solana: boolean;
  /** the answer of a free path (exact path + query), instead of the echo */
  bodies: Record<string, unknown>;
  /** the body of a paid route's 402 to a request without payment (the API's offer); a string is sent as is */
  unpaid: unknown;
  /** every request seen: method, path, whether it carried a payment, its body, its User-Agent */
  seen: Array<{ method: string; path: string; paid: boolean; body: string; payment?: any; ua?: string; session?: string }>;
};

export async function startFakeApi(): Promise<{ url: string; state: FakeState; close: () => Promise<void> }> {
  const state: FakeState = { prices: {}, payTo: PAY_TO, asset: USDC, onPayment: "settle", solana: false, bodies: {}, unpaid: {}, seen: [] };
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const path = req.url ?? "/";
      const sig = req.headers["payment-signature"];
      const payment = typeof sig === "string" ? JSON.parse(Buffer.from(sig, "base64").toString("utf8")) : undefined;
      state.seen.push({ method: req.method ?? "GET", path, paid: !!payment, body, payment, ua: req.headers["user-agent"], session: req.headers["x-findata-session"] as string | undefined });
      const json = (code: number, data: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(code, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(data));
      };

      if (path.startsWith("/company/NOPE/")) return json(404, { error: "not_found", message: "Company 'NOPE' not found (nothing was charged)" });
      const price = state.prices[path];
      if (price === undefined) return json(200, state.bodies[path] ?? { free: true, path, method: req.method, body: body || null });

      const required = (error: string) => ({
        "payment-required": b64({
          x402Version: 2,
          error,
          resource: { url: `http://${req.headers.host}${path}`, description: "test", mimeType: "application/json" },
          accepts: [
            ...(state.solana ? [{ ...SOLANA_ACCEPT, amount: price }] : []),
            { scheme: "exact", network: NETWORK, amount: price, asset: state.asset, payTo: state.payTo, maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" } },
          ],
        }),
      });
      if (!payment) {
        if (typeof state.unpaid !== "string") return json(402, state.unpaid, required("Payment required"));
        res.writeHead(402, { "content-type": "text/plain", ...required("Payment required") });
        return res.end(state.unpaid);
      }
      if (state.onPayment === "reject") return json(402, {}, required("insufficient_funds"));
      if (state.onPayment === "error") return json(500, { error: "boom" });
      return json(200, { paid: true, path }, {
        "payment-response": b64({ success: true, transaction: "0xfeed", network: NETWORK, payer: payment.payload?.authorization?.from }),
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
