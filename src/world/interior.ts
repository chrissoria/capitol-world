// Inside the House or Senate building. The members are real; what they are seen
// doing here (eating, reading, chatting) is ambient animation, not a record.

import Phaser from "phaser";
import type { Member, World } from "../data/types";
import { PALETTE, SPRITE_H, box, canvas, drawFigures, framed, type Look } from "./art";
import { T, buildBuilding, buildCommitteeRoom, buildCouncilRoom, buildSupremeCourt, buildWhiteHouse, findPath, spotXY, type Building, type CommitteeRoomSpec, type Spot, type SpotKind, type Wing } from "./building";
import { panZoom, type PanZoom } from "./camera";

export interface InteriorHooks {
  /** A legislator was clicked. */
  pick(memberId: string): void;
  /** The pile of bills on the clerk's desk was clicked. */
  pile(place: string): void;
  /** How many bills are in that pile, and what to call it. */
  pileInfo(place: string): { count: number; label: string };
  /** The wall calendar in a committee room was clicked. */
  calendar(place: string): void;
  /** An office off the room was clicked: "stats" for the one where the statistics are kept. */
  office(place: string, key: string): void;
}

/** What to show inside: a chamber by name, or a committee's hearing room. */
export interface InteriorPlace {
  place: string; // "House", "Senate", or a committee code
  committee?: CommitteeRoomSpec;
  /** A sitting is being re-staged: the floor passes from one speaker to the next. */
  sitting?: boolean;
}

const FONT = '"Trebuchet MS", "Verdana", sans-serif';
const DEPTH = { ground: 0, sorted: 10, ring: 44, emote: 46, label: 50 };
const WALK_SPEED = 70; // pixels per second, a little over four tiles
const PAGE_SPEED = 92;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;

/** What a member might get up to do, how likely, and for how many seconds. */
const OUTINGS: { kind: SpotKind; weight: number; stay: [number, number] }[] = [
  { kind: "eat", weight: 22, stay: [20, 40] },
  { kind: "desk", weight: 18, stay: [20, 50] },
  { kind: "sofa", weight: 18, stay: [18, 40] },
  { kind: "chat", weight: 14, stay: [10, 22] },
  { kind: "hearing", weight: 9, stay: [25, 50] },
  { kind: "read", weight: 8, stay: [16, 34] },
  { kind: "gym", weight: 4, stay: [14, 28] },
  { kind: "speak", weight: 4, stay: [10, 20] },
  { kind: "press", weight: 3, stay: [10, 20] },
  { kind: "preside", weight: 3, stay: [30, 60] },
];
const TOTAL_WEIGHT = OUTINGS.reduce((sum, outing) => sum + outing.weight, 0);
const EMOTES: Partial<Record<SpotKind, string>> = {
  sofa: "talk",
  chat: "talk",
  press: "talk",
  speak: "talk",
  desk: "note",
  read: "book",
};

/** How many of the public a council's chamber has coming and going. The first eight also fill the seats of a hearing. */
const VISITORS = 16;

const STAFF: { key: string; look: Look }[] = [
  ...[0, 1, 2].map((i) => ({ key: `clerk-${i}`, look: { seed: `clerk-${i}`, party: null } })),
  ...[0, 1].map((i) => ({ key: `server-${i}`, look: { seed: `server-${i}`, party: null, coat: "#f2f2f2", cap: "#ffffff" } })),
  ...[0, 1, 2, 3, 4, 5].map((i) => ({ key: `reporter-${i}`, look: { seed: `reporter-${i}`, party: null } })),
  { key: "guard-0", look: { seed: "guard-0", party: null, coat: "#2c3a5a", cap: "#1f2a44" } },
  { key: "librarian-0", look: { seed: "librarian-0", party: null, coat: "#7a4f6a" } },
  ...Array.from({ length: VISITORS }, (_, i) => ({ key: `guest-${i}`, look: { seed: `guest-${i}`, party: null } })),
  ...[0, 1, 2, 3, 4].map((i) => ({ key: `page-${i}`, look: { seed: `page-${i}`, party: null, coat: "#2f4a7a" } })),
];

interface Agent {
  id: string;
  member: Member | null;
  frame: string;
  sprite: Phaser.GameObjects.Image;
  home: Spot;
  at: Spot;
  path: { x: number; y: number }[];
  moving: boolean;
  until: number;
  stay: number;
  steps: { spot: Spot; stay: number }[];
  emote: Phaser.GameObjects.Image | null;
  prop: Phaser.GameObjects.Image | null;
  badge: Phaser.GameObjects.Image | null;
  speed: number;
  phase: number;
  bob: boolean;
  /** One of the public in a council's chamber: comes in by the door, sits, may speak, and leaves. */
  visitor?: boolean;
}

const seconds = (min: number, max: number) => (min + Math.random() * (max - min)) * 1000;

function drawEmote(kind: "talk" | "note" | "book"): HTMLCanvasElement {
  const [element, ctx] = canvas(13, 12);
  box(ctx, 1, 0, 11, 9, PALETTE.ink);
  box(ctx, 0, 1, 13, 7, PALETTE.ink);
  box(ctx, 1, 1, 11, 7, PALETTE.white);
  box(ctx, 3, 9, 3, 1, PALETTE.ink);
  box(ctx, 3, 10, 2, 1, PALETTE.ink);
  box(ctx, 4, 8, 1, 1, PALETTE.white);
  if (kind === "talk") for (const x of [3, 6, 9]) box(ctx, x, 4, 1, 2, PALETTE.ink);
  if (kind === "note") {
    box(ctx, 3, 3, 7, 1, PALETTE.steelDark);
    box(ctx, 3, 5, 5, 1, PALETTE.steelDark);
    box(ctx, 9, 5, 1, 1, PALETTE.orange);
  }
  if (kind === "book") {
    box(ctx, 3, 3, 3, 4, PALETTE.partyD);
    box(ctx, 7, 3, 3, 4, PALETTE.partyD);
    box(ctx, 6, 3, 1, 4, PALETTE.ink);
  }
  return element;
}

function drawTray(): HTMLCanvasElement {
  const [element, ctx] = canvas(10, 6);
  framed(ctx, 0, 0, 10, 6, "#c8ced6");
  box(ctx, 2, 2, 3, 2, PALETTE.orange);
  box(ctx, 6, 2, 2, 2, PALETTE.grass);
  return element;
}

export class InteriorScene extends Phaser.Scene {
  ready = false;
  wing: Wing = "House";
  private place = "House";
  private sitting = false;
  /** How much longer than usual people keep their seats: a chamber of hundreds is restless at the pace that suits a few dozen. */
  private calm = 1;
  private committee: CommitteeRoomSpec | undefined;
  private speaker: Agent | null = null;
  private nextSpeakerAt = 0;
  private plans = new Map<string, Building>();
  /** Where the public come in and go out, in a room that has a door for them. */
  private doorway: Spot | null = null;
  private b!: Building;
  private agents = new Map<string, Agent>();
  private byKind = new Map<SpotKind, Spot[]>();
  private majority = "R";
  private clock = 0;
  private pz!: PanZoom;
  private ring!: Phaser.GameObjects.Image;
  private roomLabels: Phaser.GameObjects.Text[] = [];
  /** Each room label's room, in world pixels across, so its name can wrap inside it. */
  private roomWidths: number[] = [];
  /** Words that say what is waiting here ("25 with the committee", "Calendar"), drawn large: they are what a visitor looks for. */
  private signs: { label: Phaser.GameObjects.Text; px: number; base: number }[] = [];
  /** The papers on the clerk's table: drawn larger when the camera is far out, so that they read as bills. */
  private pile: Phaser.GameObjects.Image[] = [];
  /**
   * Whether a point is in a full chamber's rows of seats, where the members sit too close together to be drawn larger.
   * Everyone else in the building, sitting or walking, is drawn at the one larger size.
   */
  private inSeats(x: number, y: number): boolean {
    const hall = this.b.rooms.find((room) => room.key === "chamber");
    return Boolean(hall) && x >= hall!.x * T && x <= (hall!.x + hall!.w) * T && y >= hall!.y * T && y <= (hall!.y + hall!.h) * T;
  }
  /** How much larger than life the people walking about are drawn when the camera is far out. */
  private walkerScale = 1;
  private nameLabels: Phaser.GameObjects.Text[] = [];
  private lastZoom = -1;
  private lastLabelPass = 0;
  private selectedId: string | null = null;
  private hoverId: string | null = null;
  private pendingFocus: string | null = null;
  private party = "";
  private onResize?: (size: Phaser.Structs.Size, base: unknown, display: unknown, previousWidth: number, previousHeight: number) => void;

  constructor(
    private world: World,
    private hooks: InteriorHooks,
  ) {
    super({ key: "interior", active: false });
  }

  init(data: Partial<InteriorPlace>) {
    this.place = data.place ?? "House";
    this.committee = data.committee;
    this.sitting = Boolean(data.sitting);
    this.wing = this.committee ? (this.committee.chamber === "Senate" ? "Senate" : "House") : this.place === "Senate" ? "Senate" : "House";
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  create() {
    const wing = this.wing;
    let members: Member[];
    let plan: Building | undefined;
    if (this.committee) {
      // A committee room is drawn afresh each visit: it differs with the meeting being shown.
      const known = new Map(this.world.members.map((member) => [member.id, member]));
      const spec = { ...this.committee, seats: this.committee.seats.filter((seat) => known.has(seat.id)) };
      plan = spec.council ? buildCouncilRoom(spec) : buildCommitteeRoom(spec);
      // A committee's members are in its room only for a meeting; a board is on its dais whenever the room is open.
      members = spec.session || spec.council ? spec.seats.map((seat) => known.get(seat.id)!) : [];
    } else if (this.place === "whitehouse") {
      // Everyone on the roster has a seat: the President in the Oval Office, the cabinet at its table, the staff at their desks.
      members = this.world.members;
      plan = this.plans.get("whitehouse");
      if (!plan) {
        plan = buildWhiteHouse(members);
        this.plans.set("whitehouse", plan);
      }
    } else if (this.place === "court") {
      // Every justice of the term on show has a chair on the bench, and that is where each starts from.
      members = this.world.members;
      plan = this.plans.get("court");
      if (!plan) {
        plan = buildSupremeCourt(members);
        this.plans.set("court", plan);
      }
    } else {
      members = this.world.members.filter((member) => member.chamber === wing && !member.left);
      plan = this.plans.get(wing);
      if (!plan) {
        const leaders: Record<string, string> = this.world.roles?.leaders ?? {};
        plan = buildBuilding(wing, members, { speaker: leaders.speaker, majority: leaders[wing] });
        this.plans.set(wing, plan);
      }
    }
    const b = (this.b = plan);
    this.speaker = null;
    this.nextSpeakerAt = 0;
    this.clock = 0;
    this.hoverId = null;
    this.agents.clear();
    this.byKind.clear();
    for (const spot of b.spots) {
      spot.taken = null;
      if (!this.byKind.has(spot.kind)) this.byKind.set(spot.kind, []);
      this.byKind.get(spot.kind)!.push(spot);
    }
    if (import.meta.env.DEV && b.spots.length) {
      // A door behind a counter once sealed off a whole room; say so while building, not after.
      const from = b.spots[0];
      const lost = b.spots.filter((spot) => spot !== from && !findPath(b, from.tx, from.ty, spot.tx, spot.ty));
      if (lost.length) console.warn(`${b.key}: ${lost.length} of ${b.spots.length} places cannot be walked to`, lost.map((spot) => `${spot.kind} ${spot.tx},${spot.ty}`));
    }
    this.calm = this.place === "House" || this.place === "Senate" ? 6 : 1; // about 30 walking in the House at a time, where it was 100
    const republicans = members.filter((member) => member.party === "R").length;
    this.majority = republicans * 2 >= members.length ? "R" : "D";

    this.makeTextures();
    this.add.image(0, 0, `inside-${b.key}`).setOrigin(0).setDepth(DEPTH.ground);
    for (let row = 0; row < b.h; row++) {
      this.add
        .image(0, row * T, `furniture-${b.key}`, row)
        .setOrigin(0)
        .setDepth(DEPTH.sorted + ((row + 1) * T) / 10000);
    }
    this.roomWidths = b.rooms.map((room) => room.w * T);
    this.roomLabels = b.rooms.map((room) =>
      // A small room keeps the short of its name: "Speaker", not "Speaker's Office".
      this.text((room.x + room.w / 2) * T, room.y * T + 9, room.label.replace(/[’']s Office$/, "").replace(/^Members[’'] Offices$/, "Offices"), room.key === "chamber" ? 12 : 10).setOrigin(0.5),
    );
    // A row of rooms with the same name ("Offices") is named once, on the first of them.
    const named = new Set<string>();
    this.roomLabels.forEach((label) => {
      if (named.has(label.text)) label.setData("repeat", true);
      named.add(label.text);
    });
    // A room not open yet is veiled, so it falls back behind the rooms that are.
    const veil = this.add.graphics().setDepth(DEPTH.sorted + 0.9);
    for (const room of b.rooms) if (room.label === "Not open yet") veil.fillStyle(0x2e2a44, 0.45).fillRect(room.x * T, room.y * T, room.w * T, room.h * T);
    this.nameLabels = [];
    for (let i = 0; i < 70; i++) this.nameLabels.push(this.text(0, 0, "", 7).setOrigin(0.5, 0).setVisible(false));

    for (const person of b.staff) {
      const at = spotXY(person);
      this.add
        .image(at.x, at.y, "staff", person.face === "up" ? `${person.frame}:b` : person.frame)
        .setOrigin(0.5, 1)
        .setDepth(DEPTH.sorted + at.y / 10000);
    }
    this.makeFloorPile();
    if (b.calendar) {
      const { x, y } = b.calendar;
      const sign = this.text(x, y - 18, "Calendar", 7, PALETTE.yellow).setOrigin(0.5, 1).setDepth(DEPTH.emote);
      this.signs.push({ label: sign, px: 15, base: 7 });
      const board = this.add.zone(x - 26, y - 18, 52, 34).setOrigin(0).setDepth(DEPTH.label).setInteractive({ cursor: "pointer" });
      board.setData("calendar", true);
    }
    for (const office of b.offices ?? []) {
      const zone = this.add.zone(office.x, office.y, office.w, office.h).setOrigin(0).setDepth(DEPTH.label).setInteractive({ cursor: "pointer" });
      zone.setData("office", office.key);
    }
    this.makeMembers(members);
    this.makeVisitors();
    this.makePages();
    this.makePlaques();

    this.ring = this.add.image(0, 0, "ring").setDepth(DEPTH.ring).setVisible(false);
    this.tweens.add({ targets: this.ring, scale: 1.25, duration: 500, yoyo: true, repeat: -1 });
    this.makeCamera();
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.ready = false;
      if (this.onResize) this.scale.off("resize", this.onResize);
      if (this.committee) {
        // Committee rooms are one-offs; do not keep their artwork in memory.
        this.textures.remove(`inside-${b.key}`);
        this.textures.remove(`furniture-${b.key}`);
      }
    });

    this.ready = true;
    this.lastZoom = -1;
    this.setFilter(this.party);
    this.setSelected(this.selectedId);
    if (this.pendingFocus) this.focus(this.pendingFocus, 0);
    this.pendingFocus = null;
  }

  private makeTextures() {
    const b = this.b;
    if (!this.textures.exists(`inside-${b.key}`)) {
      this.textures.addCanvas(`inside-${b.key}`, b.ground);
      const furniture = this.textures.addCanvas(`furniture-${b.key}`, b.over)!;
      for (let row = 0; row < b.h; row++) furniture.add(row, 0, 0, row * T, b.w * T, T);
    }
    if (this.textures.exists("staff")) return;
    const sheet = drawFigures(STAFF);
    const staff = this.textures.addCanvas("staff", sheet.canvas)!;
    for (const [key, frame] of sheet.frames) staff.add(key, 0, frame.x, frame.y, frame.w, frame.h);
    for (const kind of ["talk", "note", "book"] as const) this.textures.addCanvas(`emote-${kind}`, drawEmote(kind));
    this.textures.addCanvas("tray", drawTray());
  }

  private text(x: number, y: number, value: string, size: number, color = "#ffffff") {
    return this.add
      .text(x, y, value, {
        fontFamily: FONT,
        fontSize: `${size}px`,
        fontStyle: "bold",
        color,
        stroke: PALETTE.ink,
        strokeThickness: 3,
        align: "center",
      })
      .setResolution(3)
      .setDepth(DEPTH.label);
  }

  /** The bills on this chamber's floor, piled on the clerks' desk. */
  private makeFloorPile() {
    const { count, label: caption } = this.hooks.pileInfo(this.place);
    const { x, y } = this.b.clerk;
    const depth = DEPTH.sorted + (y + 24) / 10000;
    for (let i = 0; i < Math.min(count, 7); i++) {
      this.pile.push(this.add.image(x - 30 + i * 10, y - (i % 2) * 2, `paper-${this.wing}`).setDepth(depth));
    }
    // In a chamber the room's own name is just above the clerks' desk, so the count goes under the papers.
    const under = this.b.clerk.labelDy === undefined;
    const label = this.text(x, y + (under ? 9 : this.b.clerk.labelDy ?? -9), count ? `${count} ${caption}` : "", 7, PALETTE.yellow).setOrigin(0.5, under ? 0 : 1);
    label.setDepth(DEPTH.emote);
    this.signs.push({ label, px: 18, base: 7 });
    const zone = this.add
      .zone(x - 40, y - 12, 80, 22)
      .setOrigin(0)
      .setDepth(DEPTH.label)
      .setInteractive({ cursor: "pointer" });
    zone.setData("floor", true);
  }

  private makeAgent(id: string, member: Member | null, texture: string, home: Spot, speed: number): Agent {
    const at = spotXY(home);
    const frame = home.face === "up" ? `${id}:b` : id;
    const sprite = this.add
      .image(at.x, at.y, texture, frame)
      .setOrigin(0.5, 1)
      .setDepth(DEPTH.sorted + at.y / 10000);
    const agent: Agent = {
      id,
      member,
      frame,
      sprite,
      home,
      at: home,
      path: [],
      moving: false,
      until: 0,
      stay: 0,
      steps: [],
      emote: null,
      prop: null,
      badge: null,
      speed,
      phase: Math.random() * 5000,
      bob: false,
    };
    this.agents.set(id, agent);
    return agent;
  }

  private makeMembers(members: Member[]) {
    for (const member of members) {
      const home = this.b.seats.get(member.id);
      if (!home) continue;
      const agent = this.makeAgent(member.id, member, "members", home, WALK_SPEED * (0.9 + Math.random() * 0.25));
      agent.sprite.setInteractive({ cursor: "pointer" });
      agent.sprite.setData("member", member.id);
      agent.sprite.on("pointerover", () => (this.hoverId = member.id));
      agent.sprite.on("pointerout", () => {
        if (this.hoverId === member.id) this.hoverId = null;
      });
      if (member.n_world > 0) {
        agent.badge = this.add
          .image(agent.sprite.x, agent.sprite.y - SPRITE_H - 1, "badges", String(Math.min(member.n_world, 99)))
          .setOrigin(0.5, 1)
          .setDepth(DEPTH.emote - 1);
      }
      if (this.committee || this.b.seated) {
        agent.until = Number.POSITIVE_INFINITY; // in a meeting, members stay at the dais; the justices keep the bench
        continue;
      }
      // Start with the building already busy rather than everyone in their seat.
      if (Math.random() < 0.45 / this.calm && this.planOuting(agent)) {
        const last = agent.steps.pop()!;
        for (const step of agent.steps) step.spot.taken = null;
        agent.steps = [];
        agent.at = last.spot;
        agent.stay = last.stay * (0.3 + 0.7 * Math.random());
        this.arrive(agent);
      } else agent.until = seconds(2, 90) * this.calm;
    }
  }

  /** A plaque can be clicked like a person: it opens the card of whoever it remembers. */
  private makePlaques() {
    for (const plaque of this.b.plaques ?? []) {
      const zone = this.add
        .zone(plaque.x - 4, plaque.y - 3, 8, 6)
        .setOrigin(0)
        .setDepth(DEPTH.label)
        .setInteractive({ cursor: "pointer" });
      zone.setData("member", plaque.id);
    }
  }

  /** Pages carry papers between the offices and the rostrum. */
  private makePages() {
    const errands = this.byKind.get("errand") ?? [];
    for (let i = 0; i < Math.min(this.b.pages, errands.length); i++) {
      const home = errands[Math.floor((i * errands.length) / this.b.pages)];
      home.taken = `page-${i}`;
      const agent = this.makeAgent(`page-${i}`, null, "staff", home, PAGE_SPEED);
      agent.prop = this.add.image(agent.sprite.x, agent.sprite.y - SPRITE_H - 4, `paper-${this.wing}`).setDepth(DEPTH.emote - 1);
      agent.until = seconds(1, 8);
    }
  }

  /** The public: some already in their seats when the room opens, the rest arriving over the next minute. */
  private makeVisitors() {
    const door = this.b.door;
    const seats = this.byKind.get("hearing") ?? [];
    this.doorway = door && seats.length ? { tx: door.tx, ty: door.ty, dx: 0, kind: "errand", face: "up", room: "room", taken: null } : null;
    if (!this.doorway) return;
    for (let i = 0; i < Math.min(VISITORS, Math.floor(seats.length / 2)); i++) {
      const agent = this.makeAgent(`guest-${i}`, null, "staff", this.doorway, WALK_SPEED * (0.85 + Math.random() * 0.3));
      agent.visitor = true;
      const seat = i % 2 === 0 ? this.free("hearing", agent) : null;
      if (seat) {
        seat.taken = agent.id;
        agent.at = seat;
        agent.stay = seconds(4, 50);
        this.arrive(agent);
        agent.steps.push({ spot: this.doorway, stay: seconds(6, 45) });
      } else {
        agent.sprite.setVisible(false);
        agent.until = seconds(1, 45);
      }
    }
  }

  /** What one of the public does on a visit: a seat, for some a turn at the microphone, and out again. */
  private planVisit(agent: Agent) {
    const door = this.doorway!;
    if (agent.at !== door) {
      agent.steps.push({ spot: door, stay: seconds(6, 45) });
      return;
    }
    const seat = this.free("hearing", agent);
    if (!seat) return;
    seat.taken = agent.id;
    agent.steps.push({ spot: seat, stay: seconds(10, 45) });
    // The microphone is held from now, so only one person at a time is on the way to it.
    const microphone = Math.random() < 0.6 ? this.free("speak", agent) : null;
    if (microphone) {
      microphone.taken = agent.id;
      agent.steps.push({ spot: microphone, stay: seconds(9, 18) });
      const after = Math.random() < 0.5 ? this.free("hearing", agent) : null;
      if (after) {
        after.taken = agent.id;
        agent.steps.push({ spot: after, stay: seconds(8, 30) });
      }
    }
    agent.steps.push({ spot: door, stay: seconds(6, 45) });
  }

  private makeCamera() {
    const camera = this.cameras.main;
    const pad = 700;
    camera.setBackgroundColor(PALETTE.ink);
    camera.setBounds(-pad, -pad, this.b.w * T + pad * 2, this.b.h * T + pad * 2);
    camera.setRoundPixels(true);
    this.pz = panZoom(this, MIN_ZOOM, MAX_ZOOM);
    this.fit(0);
    this.onResize = (size, _base, _display, previousWidth, previousHeight) => {
      camera.scrollX -= (size.width - previousWidth) / 2;
      camera.scrollY -= (size.height - previousHeight) / 2;
      this.lastZoom = -1;
    };
    this.scale.on("resize", this.onResize);
    this.input.on("gameobjectup", (pointer: Phaser.Input.Pointer, object: Phaser.GameObjects.GameObject) => {
      if (pointer.downElement !== this.game.canvas || pointer.upElement !== this.game.canvas) return;
      if (pointer.getDistance() > 8) return;
      const member = object.getData("member") as string | undefined;
      if (member) this.hooks.pick(member);
      else if (object.getData("floor")) this.hooks.pile(this.place);
      else if (object.getData("calendar")) this.hooks.calendar(this.place);
      else if (object.getData("office")) this.hooks.office(this.place, object.getData("office") as string);
    });
  }

  // ── Called from the map scene ──────────────────────────────────────────────

  /** The room a member's figure is in, or null when they are not in this building. */
  whereIs(id: string): string | null {
    if (!this.ready) return null;
    if (this.b.plaques?.some((plaque) => plaque.id === id)) return "On a plaque";
    const agent = this.agents.get(id);
    if (!agent?.member) return null;
    if (this.committee) return "At the dais";
    const room = agent.at.room === "corridor" ? "Corridor" : (this.b.rooms.find((entry) => entry.key === agent.at.room)?.label ?? "");
    if (agent.moving) return agent.at === agent.home ? "Walking back to their seat" : `Walking to the ${room}`;
    return agent.at === agent.home ? "At their seat" : room;
  }

  setSelected(id: string | null) {
    this.selectedId = id;
    if (this.ready) this.ring.setVisible(Boolean(id && this.agents.has(id)));
  }

  focus(id: string, duration = 600) {
    if (!this.ready) {
      this.pendingFocus = id;
      return;
    }
    const agent = this.agents.get(id);
    const plaque = agent ? undefined : this.b.plaques?.find((entry) => entry.id === id);
    if (agent) this.pz.flyTo(agent.sprite.x, agent.sprite.y - 12, Math.max(this.cameras.main.zoom, 2.6), duration);
    else if (plaque) this.pz.flyTo(plaque.x, plaque.y + 14, Math.max(this.cameras.main.zoom, 4), duration);
  }

  setFilter(party: string) {
    this.party = party;
    if (!this.ready) return;
    for (const agent of this.agents.values()) {
      const dim = Boolean(party && agent.member && agent.member.party !== party);
      agent.sprite.setAlpha(dim ? 0.25 : 1);
      agent.badge?.setAlpha(dim ? 0.25 : 1);
    }
  }

  zoomBy(factor: number) {
    if (this.ready) this.pz.zoomBy(factor);
  }

  fit(duration = 500) {
    const camera = this.cameras.main;
    const width = this.b.w * T;
    const height = this.b.h * T;
    // Leave room at the top for the title and buttons that sit over the view.
    const header = Math.min(96, camera.height * 0.22);
    const zoom = Math.min(camera.width / (width + 48), (camera.height - header) / (height + 32));
    this.pz.flyTo(width / 2, height / 2 - header / 2 / zoom, zoom, duration);
  }

  // ── The daily bustle ───────────────────────────────────────────────────────

  private free(kind: SpotKind, agent: Agent): Spot | null {
    const party = agent.member?.party === "R" ? "R" : "D";
    const keptTo = agent.member ? this.b.confined?.get(agent.member.id) : undefined;
    let own: Spot | null = null;
    const open: Spot[] = [];
    for (const spot of this.byKind.get(kind) ?? []) {
      if (spot.taken || spot === agent.at) continue;
      if (keptTo && spot.room !== keptTo) continue;
      if (spot.party && spot.party !== party) continue;
      if (spot.owner) {
        if (spot.owner === agent.id) own = spot;
        continue;
      }
      open.push(spot);
    }
    return own ?? (open.length ? open[Math.floor(Math.random() * open.length)] : null);
  }

  /** Decide where to go next and hold the places. False when everywhere suitable is full. */
  private planOuting(agent: Agent): boolean {
    for (let attempt = 0; attempt < 3; attempt++) {
      let roll = Math.random() * TOTAL_WEIGHT;
      const outing = OUTINGS.find((entry) => (roll -= entry.weight) < 0) ?? OUTINGS[0];
      if (outing.kind === "preside" && agent.member?.party !== this.majority) continue;
      const spot = this.free(outing.kind, agent);
      if (!spot) continue;
      if (outing.kind === "eat") {
        const line = this.free("queue", agent);
        if (line) {
          line.taken = agent.id;
          agent.steps.push({ spot: line, stay: seconds(2, 5) });
        }
      }
      spot.taken = agent.id;
      agent.steps.push({ spot, stay: seconds(outing.stay[0], outing.stay[1]) });
      if (outing.kind !== "chat" && Math.random() < 0.25) {
        const chat = this.free("chat", agent);
        if (chat) {
          chat.taken = agent.id;
          agent.steps.push({ spot: chat, stay: seconds(5, 12) });
        }
      }
      return true;
    }
    return false;
  }

  private next(agent: Agent) {
    if (agent.member && this.b.seated) {
      // In this building the named people keep their places: justices do not leave the bench.
      agent.until = this.clock + seconds(20, 60);
      return;
    }
    if (agent.visitor && !agent.steps.length) this.planVisit(agent);
    if (!agent.steps.length && !agent.visitor) {
      if (!agent.member) {
        const errand = this.free("errand", agent);
        if (errand) {
          errand.taken = agent.id;
          agent.steps.push({ spot: errand, stay: seconds(3, 9) });
        }
      } else if (agent.at !== agent.home) agent.steps.push({ spot: agent.home, stay: seconds(25, 100) * this.calm });
      else this.planOuting(agent);
    }
    const step = agent.steps.shift();
    if (!step) {
      agent.until = this.clock + seconds(8, 20);
      return;
    }
    if (agent.member || agent.visitor) {
      agent.emote?.destroy();
      agent.prop?.destroy();
      agent.emote = agent.prop = null;
    }
    const tiles = findPath(this.b, agent.at.tx, agent.at.ty, step.spot.tx, step.spot.ty);
    if (!tiles) {
      // No way there: stay put rather than walk through a wall.
      for (const planned of [step, ...agent.steps]) if (planned.spot !== agent.home) planned.spot.taken = null;
      agent.steps = [];
      agent.until = this.clock + seconds(8, 20);
      return;
    }
    agent.bob = false;
    if (agent.at !== agent.home || !agent.member) agent.at.taken = null;
    agent.path = tiles.map((tile) => spotXY(tile));
    const end = spotXY(step.spot);
    if (agent.path.length) agent.path[agent.path.length - 1] = end;
    else agent.path.push(end);
    agent.at = step.spot;
    agent.stay = step.stay;
    agent.moving = true;
    agent.sprite.setVisible(true);
  }

  private setFrame(agent: Agent, back: boolean, flip = false) {
    const frame = back ? `${agent.id}:b` : agent.id;
    if (frame !== agent.frame) {
      agent.frame = frame;
      agent.sprite.setFrame(frame);
    }
    agent.sprite.setFlipX(flip);
  }

  private arrive(agent: Agent) {
    const spot = agent.at;
    const at = spotXY(spot);
    agent.moving = false;
    agent.path = [];
    agent.until = this.clock + agent.stay;
    agent.sprite.setPosition(at.x, at.y).setOrigin(0.5, 1).setDepth(DEPTH.sorted + at.y / 10000);
    this.setFrame(agent, spot.face === "up");
    this.attach(agent);
    if (agent.visitor) {
      // Out of the door is out of sight; at the microphone, they are speaking.
      agent.sprite.setVisible(spot !== this.doorway);
      if (spot.kind === "speak") agent.emote = this.add.image(at.x + 7, at.y - SPRITE_H, "emote-talk").setOrigin(0.5, 1).setDepth(DEPTH.emote);
      return;
    }
    if (!agent.member) return;
    agent.bob = spot.kind === "gym";
    const emote = EMOTES[spot.kind] ?? (spot.kind === "hearing" && spot.face === "down" ? "talk" : undefined);
    if (emote) agent.emote = this.add.image(at.x + 7, at.y - SPRITE_H, `emote-${emote}`).setOrigin(0.5, 1).setDepth(DEPTH.emote);
    if (spot.kind === "eat" && spot.table !== undefined) {
      const y = spot.table * T + (spot.face === "down" ? -3 : 3);
      agent.prop = this.add.image(at.x, y, "tray").setDepth(DEPTH.sorted + ((spot.table + 1) * T + 0.5) / 10000);
    }
  }

  /** Keep the things a figure carries (badge, papers) with it. */
  private attach(agent: Agent) {
    const { x, y } = agent.sprite;
    const tall = SPRITE_H * agent.sprite.scaleY;
    agent.badge?.setPosition(x, y - tall - 1);
    if (!agent.member) agent.prop?.setPosition(x, y - tall - 4);
  }

  private walk(agent: Agent, dt: number) {
    const sprite = agent.sprite;
    let remaining = agent.speed * dt;
    while (remaining > 0 && agent.path.length) {
      const target = agent.path[0];
      const dx = target.x - sprite.x;
      const dy = target.y - sprite.y;
      const distance = Math.hypot(dx, dy);
      if (distance <= remaining) {
        sprite.setPosition(target.x, target.y);
        agent.path.shift();
        remaining -= distance;
        continue;
      }
      sprite.setPosition(sprite.x + (dx / distance) * remaining, sprite.y + (dy / distance) * remaining);
      const vertical = Math.abs(dy) > Math.abs(dx);
      this.setFrame(agent, vertical && dy < 0, !vertical && dx < 0);
      remaining = 0;
    }
    if (!agent.path.length) return this.arrive(agent);
    sprite.setDepth(DEPTH.sorted + sprite.y / 10000);
    this.attach(agent);
  }

  update(time: number, delta: number) {
    const dt = Math.min(delta, 100) / 1000;
    this.clock += dt * 1000;
    const step = Math.floor(this.clock / 150);
    const showEmotes = this.cameras.main.zoom >= 0.9;
    for (const agent of this.agents.values()) {
      // In a small room everyone is drawn larger; in a full chamber only those on the move, or the seats would overlap.
      const size = this.agents.size < 60 || !this.inSeats(agent.sprite.x, agent.sprite.y) ? this.walkerScale : 1;
      if (agent.sprite.scale !== size) {
        agent.sprite.setScale(size);
        this.attach(agent);
      }
      if (agent.moving) this.walk(agent, dt);
      else if (this.clock >= agent.until) this.next(agent);
      if (agent.moving || agent.bob) agent.sprite.setOrigin(0.5, 1 + ((step + Math.floor(agent.phase)) % 2) * 0.045);
      if (agent.emote) {
        const talking = agent.emote.texture.key === "emote-talk";
        agent.emote.setVisible(showEmotes && (!talking || (this.clock + agent.phase) % 2600 < 1300));
      }
    }
    if ((this.committee?.session || this.committee?.council || this.sitting) && this.clock >= this.nextSpeakerAt) this.passTheFloor();
    this.applyLod();
    if (this.selectedId) {
      const agent = this.agents.get(this.selectedId);
      if (agent) this.ring.setPosition(agent.sprite.x, agent.sprite.y - 2);
    }
    if (time - this.lastLabelPass > 160) {
      this.lastLabelPass = time;
      this.placeNameLabels();
    }
  }

  /** In a meeting, one member at a time has the floor. */
  private passTheFloor() {
    const seated = [...this.agents.values()].filter((agent) => agent.member);
    this.speaker?.emote?.destroy();
    if (this.speaker) this.speaker.emote = null;
    this.speaker = seated.length ? seated[Math.floor(Math.random() * seated.length)] : null;
    if (this.speaker) {
      const { x, y } = this.speaker.sprite;
      this.speaker.emote = this.add.image(x + 7, y - SPRITE_H, "emote-talk").setOrigin(0.5, 1).setDepth(DEPTH.emote);
    }
    this.nextSpeakerAt = this.clock + seconds(2.5, 6);
  }

  // ── Level of detail ────────────────────────────────────────────────────────

  private applyLod() {
    const zoom = this.cameras.main.zoom;
    if (Math.abs(zoom - this.lastZoom) < 0.001) return;
    this.lastZoom = zoom;
    const showBadges = zoom >= 1.6;
    for (const agent of this.agents.values()) agent.badge?.setVisible(showBadges);
    // Room names keep one size on screen and wrap inside their room, so neighbours do not run together.
    this.roomLabels.forEach((label, n) => {
      // The room the building is for is named large; the rooms around it are quieter, and a room not open yet quieter still.
      const room = this.b.rooms[n];
      const main = room.key === "chamber" || room.key === "room";
      const base = room.key === "chamber" ? 12 : 10;
      const scale = (main ? 19 : 14) / (base * zoom);
      label.setBackgroundColor(main ? "" : "rgba(46, 42, 68, 0.78)").setPadding(main ? 0 : 3, 1, main ? 0 : 3, 1);
      label.setScale(scale).setAlpha(1).setWordWrapWidth(Math.max(30, (this.roomWidths[n] - 28) / scale)).setVisible(zoom < 2.4 && !label.getData("repeat"));
    });
    for (const sign of this.signs) {
      sign.label.setScale(Math.max(1, sign.px / (sign.base * zoom)));
      // Kept inside the building's walls.
      const half = sign.label.displayWidth / 2;
      const home = sign.label.getData("x") ?? sign.label.x;
      sign.label.setData("x", home).setX(Phaser.Math.Clamp(home, half + 30, this.b.w * T - half - 30));
    }
    this.walkerScale = Phaser.Math.Clamp(1.6 / zoom, 1, 2.5);
    const pileScale = Phaser.Math.Clamp(24 / (11 * zoom), 1.2, 3);
    for (const paper of this.pile) paper.setScale(pileScale);
    // The count under a chamber's pile keeps clear of the papers as they grow.
    const pileLabel = this.signs.find((sign) => sign.px === 18)?.label;
    if (pileLabel && pileLabel.originY === 0) pileLabel.setY(this.b.clerk.y + 6 * pileScale + 3);
  }

  /** Names for whoever is pointed at or selected, and, close up, for everyone on the move. */
  private placeNameLabels() {
    const camera = this.cameras.main;
    this.nameLabels.forEach((label) => label.setVisible(false));
    const view = camera.worldView;
    let used = 0;
    const show = (agent: Agent | undefined, scale: number) => {
      if (!agent?.member || used >= this.nameLabels.length) return;
      const last = agent.member.name.split(" ").slice(-1)[0];
      this.nameLabels[used++]
        .setText(agent.member.state ? `${last}\n${agent.member.state}` : last)
        .setPosition(agent.sprite.x, agent.sprite.y)
        .setScale(scale)
        .setAlpha(agent.sprite.alpha)
        .setVisible(true);
    };
    const featured = Phaser.Math.Clamp(1.5 / camera.zoom, 0.6, 2.4);
    if (this.hoverId) show(this.agents.get(this.hoverId), featured);
    if (this.selectedId && this.selectedId !== this.hoverId) show(this.agents.get(this.selectedId), featured);
    if (camera.zoom < 2.2) return;
    const scale = Phaser.Math.Clamp(2.4 / camera.zoom, 0.5, 1);
    for (const agent of this.agents.values()) {
      if (!agent.moving) continue; // seats and tables are too close together for names
      if (agent.id === this.hoverId || agent.id === this.selectedId) continue;
      if (view.contains(agent.sprite.x, agent.sprite.y)) show(agent, scale);
    }
  }
}
