import type { DiscordActivity, DiscordConnection } from "./discord-ipc";

// Rich Presence: the Discord app on this computer shows "Playing Open Game
// Master" with the game's logo, and whether the player is at a table.
// Discord knows the game by its application in the Developer Portal; the
// logo is that application's Rich Presence art asset named LOGO_ASSET.
// Nothing here is a secret: an application id is public.
export const DISCORD_APPLICATION_ID = "1579642663517552723";
export const LOGO_ASSET = "logo";

// How long to wait before looking for Discord again: it may be started
// after this app, or restarted while it runs.
const RETRY_MS = 20_000;

export function presenceActivity(atTable: boolean, startedAt: number): DiscordActivity {
  return {
    details: atTable ? "At the table" : "In the menus",
    timestamps: { start: startedAt },
    assets: { large_image: LOGO_ASSET, large_text: "Open Game Master" },
  };
}

export interface PresenceOptions {
  connect: () => Promise<DiscordConnection | null>;
  startedAt: number;
  retryMs?: number;
  setTimer?: (callback: () => void, ms: number) => { unref?: () => void } | number;
  clearTimer?: (timer: unknown) => void;
}

export class DiscordPresence {
  private enabled = false;
  private atTable = false;
  private connection: DiscordConnection | null = null;
  private connecting = false;
  private timer: unknown = null;
  private readonly retryMs: number;
  private readonly setTimer: NonNullable<PresenceOptions["setTimer"]>;
  private readonly clearTimer: NonNullable<PresenceOptions["clearTimer"]>;

  constructor(private readonly options: PresenceOptions) {
    this.retryMs = options.retryMs ?? RETRY_MS;
    this.setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (on) {
      void this.connect();
      return;
    }
    this.cancelRetry();
    const connection = this.connection;
    this.connection = null;
    if (connection) {
      connection.setActivity(null);
      connection.close();
    }
  }

  setAtTable(atTable: boolean): void {
    if (atTable === this.atTable) return;
    this.atTable = atTable;
    this.connection?.setActivity(presenceActivity(this.atTable, this.options.startedAt));
  }

  private async connect(): Promise<void> {
    if (!this.enabled || this.connection || this.connecting) return;
    this.connecting = true;
    let connection: DiscordConnection | null = null;
    try {
      connection = await this.options.connect();
    } catch {
      connection = null;
    } finally {
      this.connecting = false;
    }
    if (!this.enabled) {
      connection?.close();
      return;
    }
    if (!connection) {
      this.retryLater();
      return;
    }
    this.connection = connection;
    connection.onClose(() => {
      if (this.connection !== connection) return;
      this.connection = null;
      this.retryLater();
    });
    connection.setActivity(presenceActivity(this.atTable, this.options.startedAt));
  }

  private retryLater(): void {
    if (!this.enabled || this.timer !== null) return;
    const timer = this.setTimer(() => {
      this.timer = null;
      void this.connect();
    }, this.retryMs);
    // A pending look for Discord never keeps the app from quitting.
    if (typeof timer === "object" && timer.unref) timer.unref();
    this.timer = timer;
  }

  private cancelRetry(): void {
    if (this.timer === null) return;
    this.clearTimer(this.timer);
    this.timer = null;
  }
}
