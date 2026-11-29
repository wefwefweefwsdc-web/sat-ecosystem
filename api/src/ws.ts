/**
 * The websocket adapter, on its own so the app and the server share one instance of it.
 *
 * `createBunWebSocket` hands back a matched pair: `upgradeWebSocket`, a Hono handler that
 * turns a request into a socket, and `websocket`, the handler table `Bun.serve` needs in
 * order to run the sockets that handler opens. They talk to each other through a symbol on
 * the request, so calling `createBunWebSocket` twice gives two halves that never meet.
 */
import { createBunWebSocket } from "hono/bun";
import type { ServerWebSocket } from "bun";

export const { upgradeWebSocket, websocket } = createBunWebSocket<ServerWebSocket>();
