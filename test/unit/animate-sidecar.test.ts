import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, afterEach } from "vitest";
import { sidecar } from "@/lib/animate";

// The worker used to die on an undici assertion when the Python sidecar closed its socket: socket trouble must reject.
describe("sidecar.post (node:http, one connection per request)", () => {
  let server: http.Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));
  const listen = (h: http.RequestListener) =>
    new Promise<string>((r) => { server = http.createServer(h).listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}/render`)); });

  it("returns status + body (HTTP/1.0-style close after the body)", async () => {
    const url = await listen((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c)).on("end", () => {
        res.writeHead(422, { "content-type": "application/json", connection: "close" });
        res.end(JSON.stringify({ echo: JSON.parse(body).code }));
      });
    });
    const res = await sidecar.post(url, JSON.stringify({ code: "x" }), 5000);
    expect([res.status, await res.json()]).toEqual([422, { echo: "x" }]);
  });
  it("a socket closed mid-response rejects instead of crashing", async () => {
    const url = await listen((_req, res) => { res.writeHead(200, { "content-length": "100" }); res.write("partial"); res.socket?.destroy(); });
    await expect(sidecar.post(url, "{}", 5000)).rejects.toThrow();
  });
  it("times out", async () => {
    const url = await listen(() => {});
    await expect(sidecar.post(url, "{}", 100)).rejects.toThrow(/timed out/);
  });
});
