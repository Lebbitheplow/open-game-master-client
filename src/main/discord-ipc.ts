import net from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";

// The Discord client's local RPC socket, the one Rich Presence goes
// through: a named pipe on Windows, a Unix socket elsewhere. Each message is
// an 8-byte header (opcode, then the JSON's byte length, both 32-bit little
// endian) and the JSON. Written here rather than taken from npm: it is this
// small, and the app ships with one runtime dependency.

const OP_HANDSHAKE = 0;
const OP_FRAME = 1;
const OP_CLOSE = 2;
const OP_PING = 3;
const OP_PONG = 4;

// A reply larger than this is no Discord client's.
const MAX_FRAME_BYTES = 64 * 1024;

export interface DiscordActivity {
  details?: string;
  state?: string;
  timestamps?: { start?: number };
  assets?: { large_image?: string; large_text?: string };
}

export interface DiscordConnection {
  // null clears the activity.
  setActivity(activity: DiscordActivity | null): void;
  close(): void;
  onClose(handler: () => void): void;
}

export function encodeFrame(op: number, payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.alloc(8);
  header.writeUInt32LE(op, 0);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

// Splits what arrived into whole frames; what is left waits for more.
export function decodeFrames(buffer: Buffer): { frames: { op: number; data: unknown }[]; rest: Buffer } {
  const frames: { op: number; data: unknown }[] = [];
  let offset = 0;
  while (buffer.length - offset >= 8) {
    const op = buffer.readUInt32LE(offset);
    const length = buffer.readUInt32LE(offset + 4);
    if (length > MAX_FRAME_BYTES) throw new Error("Discord sent a frame too large to be one.");
    if (buffer.length - offset - 8 < length) break;
    const text = buffer.subarray(offset + 8, offset + 8 + length).toString("utf8");
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      // A frame that is not JSON carries nothing this client reads.
    }
    frames.push({ op, data });
    offset += 8 + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

// Where a running Discord listens. Discord numbers its sockets 0 to 9 and
// takes the first free one. On Linux it sits in the runtime directory, or
// under its sandbox's folder there for the Discord flatpak and snap; this
// app's own flatpak sees those through its finishArgs (electron-builder.yml).
export function discordSocketPaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const numbers = Array.from({ length: 10 }, (_, i) => i);
  if (platform === "win32") return numbers.map((i) => `\\\\?\\pipe\\discord-ipc-${i}`);
  const bases = [env.XDG_RUNTIME_DIR, env.TMPDIR, env.TMP, env.TEMP, "/tmp"].filter(
    (dir, index, all): dir is string => typeof dir === "string" && dir !== "" && all.indexOf(dir) === index,
  );
  const sandboxes = platform === "linux" ? ["", "app/com.discordapp.Discord", "snap.discord"] : [""];
  const paths: string[] = [];
  for (const base of bases) {
    for (const sandbox of sandboxes) {
      for (const i of numbers) paths.push(path.join(base, sandbox, `discord-ipc-${i}`));
    }
  }
  return paths;
}

function openSocket(socketPath: string, timeoutMs: number): Promise<net.Socket | null> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    const done = (result: net.Socket | null): void => {
      clearTimeout(timer);
      socket.off("connect", onConnect);
      socket.off("error", onError);
      if (!result) socket.destroy();
      resolve(result);
    };
    const onConnect = (): void => done(socket);
    const onError = (): void => done(null);
    const timer = setTimeout(() => done(null), timeoutMs);
    socket.once("connect", onConnect);
    socket.once("error", onError);
  });
}

// Says hello on the socket and waits for Discord's READY. null when the
// other end is not a Discord client that knows this application.
function handshake(socket: net.Socket, clientId: string, pid: number, timeoutMs: number, log: (line: string) => void): Promise<DiscordConnection | null> {
  return new Promise((resolve) => {
    let pending: Buffer = Buffer.alloc(0);
    let ready = false;
    let closed = false;
    const closeHandlers: (() => void)[] = [];
    const finish = (): void => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      socket.destroy();
      if (!ready) resolve(null);
      else for (const handler of closeHandlers) handler();
    };
    const send = (op: number, payload: unknown): void => {
      if (!closed) socket.write(encodeFrame(op, payload));
    };
    const connection: DiscordConnection = {
      setActivity(activity) {
        send(OP_FRAME, { cmd: "SET_ACTIVITY", args: activity ? { pid, activity } : { pid }, nonce: randomUUID() });
      },
      close() {
        if (closed) return;
        send(OP_CLOSE, {});
        finish();
      },
      onClose(handler) {
        closeHandlers.push(handler);
      },
    };
    const timer = setTimeout(finish, timeoutMs);
    socket.on("data", (chunk: Buffer) => {
      let frames: { op: number; data: unknown }[];
      try {
        ({ frames, rest: pending } = decodeFrames(Buffer.concat([pending, chunk])));
      } catch {
        finish();
        return;
      }
      for (const frame of frames) {
        const data = (frame.data && typeof frame.data === "object" ? frame.data : {}) as Record<string, unknown>;
        if (frame.op === OP_PING) send(OP_PONG, frame.data);
        else if (frame.op === OP_CLOSE) {
          log(`Discord closed the connection: ${String(data.message ?? "")}`);
          finish();
        } else if (frame.op === OP_FRAME && data.evt === "READY" && !ready) {
          ready = true;
          clearTimeout(timer);
          resolve(connection);
        } else if (frame.op === OP_FRAME && data.evt === "ERROR") {
          const detail = (data.data && typeof data.data === "object" ? data.data : {}) as Record<string, unknown>;
          log(`Discord refused ${String(data.cmd ?? "a command")}: ${String(detail.message ?? "")}`);
        }
      }
    });
    socket.on("error", finish);
    socket.on("close", finish);
    send(OP_HANDSHAKE, { v: 1, client_id: clientId });
  });
}

// The first Discord client that answers on any of the paths, or null when
// none is running (or none can be reached from here).
export async function connectDiscord(
  clientId: string,
  paths: string[],
  options: { pid: number; timeoutMs?: number; log?: (line: string) => void },
): Promise<DiscordConnection | null> {
  const timeoutMs = options.timeoutMs ?? 3000;
  const log = options.log ?? (() => {});
  for (const socketPath of paths) {
    const socket = await openSocket(socketPath, timeoutMs);
    if (!socket) continue;
    const connection = await handshake(socket, clientId, options.pid, timeoutMs, log);
    if (connection) return connection;
  }
  return null;
}
