import { DeliveryError, type DestinationDriver, type Notification } from "../types";
import {
  asRecord,
  escapeHtml,
  hexColor,
  plainBody,
  requireString,
  requireUrl,
  subject,
} from "./format";
import { request } from "./http";
import { parseServerAuth, type ServerAuth, serverAuthHeaders } from "./server";

/** A Matrix room, through the client-server API with a bot's access token. */
export interface MatrixConfig extends ServerAuth {
  homeserverUrl: string;
  accessToken: string;
  /** Room ID (!abc:example.org) or alias (#alerts:example.org). */
  room: string;
}

/** Room version 12 IDs have no server part. */
const ROOM = /^(![^\s:]+(:\S+)?|#[^\s:]+:\S+)$/;

export function buildMatrixPayload(n: Notification) {
  const title = subject(n.alert);
  const body = plainBody(n);
  return {
    // m.notice is meant for bots, but clients do not notify for it by default.
    msgtype: "m.text",
    body: `${title}\n\n${body}`,
    format: "org.matrix.custom.html",
    formatted_body: `<strong><font color="${hexColor(n.alert)}">${escapeHtml(title)}</font></strong><br><br>${escapeHtml(body).replace(/\n/g, "<br>")}`,
  };
}

export const matrix: DestinationDriver<MatrixConfig> = {
  type: "matrix",
  parseConfig(input) {
    const c = asRecord(input);
    const room = requireString(c.room, "room").trim();
    if (!ROOM.test(room)) {
      throw new Error(
        "room must be a room ID like !abc:example.org or an alias like #alerts:example.org",
      );
    }
    return {
      homeserverUrl: requireUrl(c.homeserverUrl, "homeserverUrl").replace(/\/+$/, ""),
      accessToken: requireString(c.accessToken, "accessToken"),
      room,
      ...parseServerAuth(c, { basicAuth: false }),
    };
  },
  async send(n, cfg) {
    const api = `${cfg.homeserverUrl}/_matrix/client/v3`;
    const headers = { ...serverAuthHeaders(cfg), authorization: `Bearer ${cfg.accessToken}` };

    let roomId = cfg.room;
    if (roomId.startsWith("#")) {
      const res = await request(
        `${api}/directory/room/${encodeURIComponent(roomId)}`,
        { method: "GET", headers },
        "Matrix",
      );
      const found = ((await res.json().catch(() => null)) as { room_id?: unknown } | null)?.room_id;
      if (typeof found !== "string") {
        throw new DeliveryError(`Matrix returned no room for ${cfg.room}`, false);
      }
      roomId = found;
    }

    await request(
      `${api}/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${crypto.randomUUID()}`,
      { method: "PUT", body: JSON.stringify(buildMatrixPayload(n)), headers },
      "Matrix",
    );
  },
};
