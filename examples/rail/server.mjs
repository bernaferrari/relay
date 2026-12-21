import { createServer } from "node:http";
import { railDemo } from "../../packages/server/src/rail-demo.ts";

const mode = ["sold-out", "slow", "missing"].find((value) => process.argv.includes("--" + value));
const server = createServer((request, response) => {
  if (request.url === "/reserve" && request.method === "POST") {
    const soldOut = mode === "sold-out";
    response.writeHead(soldOut ? 409 : 200, {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain",
    });
    response.end(soldOut ? "Train sold out" : "Booking confirmed");
    return;
  }
  if (request.url !== "/") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "Cache-Control": "no-store",
    "Content-Type": "text/html; charset=utf-8",
  });
  response.end(railDemo(mode, true));
});
server.listen(4173, "127.0.0.1", () => {
  console.log("Open http://127.0.0.1:4173", mode ?? "seats available");
});
