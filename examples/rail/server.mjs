// A local, repeatable booking flow for Relay's first-test guide.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const page = readFileSync(new URL("./index.html", import.meta.url));
const soldOut = process.argv.includes("--sold-out");
const server = createServer((request, response) => {
  response.setHeader("Cache-Control", "no-store");
  if (request.url === "/reserve" && request.method === "POST") {
    response.writeHead(soldOut ? 409 : 200, { "Content-Type": "text/plain" });
    response.end(soldOut ? "Train sold out" : "Booking confirmed");
    return;
  }
  if (request.url !== "/") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(page);
});
server.listen(4173, "127.0.0.1", () => {
  console.log("Open http://127.0.0.1:4173", soldOut ? "(sold out)" : "(seats available)");
});
