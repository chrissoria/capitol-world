import Phaser from "phaser";
import { loadCommittees } from "../data/load";
import { liveMeeting, meetingTime } from "../data/meetings";
import type { Bill, Chamber, Member, MoveEvent, World } from "../data/types";
import { locKey } from "../data/types";
import {
  PALETTE,
  SPRITE_H,
  drawBadges,
  drawBelt,
  drawCrate,
  drawForest,
  drawGround,
  type Landmark,
  drawMembers,
  drawPaper,
  drawRing,
  drawRobot,
} from "./art";
import type { Wing } from "./building";
import { ERA } from "./era";
import { InteriorScene } from "./interior";
import { CORE_STYLES, MAP_H, MAP_W, TILE, anchorOf, buildLayout, route, siteKeyFor, type Layout, type Site } from "./layout";

export type Target =
  | { type: "bill"; id: string }
  | { type: "member"; id: string }
  | { type: "site"; id: string };

export interface SceneHooks {
  onSelect(target: Target | null): void;
  onClock(label: string | null, progress: number): void;
  /** The view moved inside a building, or back out to the map (null). */
  onPlace(inside: PlaceInfo | null): void;
  /** The wall calendar in a committee's room was clicked. */
  onCalendar(code: string): void;
  /** An office off a room was clicked: "stats" for the one where the statistics are kept. */
  onOffice?(place: string, key: string): void;
  /** A gate to another world was clicked. */
  onTravel(world: string): void;
  onReady(): void;
}

export interface PlaceInfo {
  /** "House", "Senate", or a committee code. */
  place: string;
  /** How to name it after "Inside". */
  label: string;
  note: string;
}

export interface Filter {
  party: string;
  policyArea: string;
  stage: string;
  /** Only bills that are dead (vetoed, voted down, or expired). */
  dead: boolean;
}

const FONT = '"Trebuchet MS", "Verdana", sans-serif';
const paperOf = (bill: Bill) => (bill.type === "EO" ? "paper-Order" : bill.type.startsWith("S") ? "paper-Senate" : "paper-House");
const DEPTH = { ground: 0, belt: 1, zone: 2, dock: 5, member: 10, mover: 40, ring: 9, label: 50 };
const ROBOT_SPEED = 430; // pixels per second
const WALK_SPEED = 300;
const BELT_SPEED = 150;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 4;

interface DockView {
  papers: Phaser.GameObjects.Image[];
  crate?: Phaser.GameObjects.Image;
  more?: Phaser.GameObjects.Text;
}

type Point = { x: number; y: number };

interface Trip {
  actor: string | null;
  role: string;
  from: Site | null;
  to: Site;
  bills: string[];
  /** Where a first journey sets out from, when it is not the world's usual starting place. */
  origin?: Site;
  /** The day it happened, for a replay that runs over many days. */
  date?: string;
}

interface Walker {
  /** A pale disc under the figure, so it stands out from the grass and paths. */
  halo: Phaser.GameObjects.Ellipse;
  tag: Phaser.GameObjects.Text;
  paper: Phaser.GameObjects.Image;
  count?: Phaser.GameObjects.Text;
}

interface SiteView {
  site: Site;
  label: Phaser.GameObjects.Text;
  count: Phaser.GameObjects.Text;
  major: boolean;
  /** For a committee: one word for its name when the whole map is on screen, and the full short name close up. */
  tiny?: string;
  /** A sheet of paper beside the count, far out, so that the number reads as so many bills. */
  icon: Phaser.GameObjects.Image;
}

/**
 * A committee's name in a word or two that anyone can read, for when its building is small on screen: what the committee
 * looks after, in plain words ("Ways and Means" writes the tax laws, so "Taxes"). The first that matches the full name wins.
 */
const PLAIN_NAMES: [RegExp, string][] = [
  [/ways and means|ways & means|taxation/i, "Taxes"],
  [/appropriations/i, "Spending"],
  [/armed services/i, "Military"],
  [/agriculture/i, "Farms"],
  [/house administration|rules and administration|rules & administration/i, "Rules"],
  [/strategic competition|china/i, "China"],
  [/human rights/i, "Rights"],
  [/narcotics/i, "Drugs"],
  [/indian affairs/i, "Tribes"],
  [/intelligence/i, "Spying"],
  [/veterans/i, "Veterans"],
  [/homeland/i, "Homeland"],
  [/health, education|health education/i, "Health"],
  [/education/i, "Schools"],
  [/energy/i, "Energy"],
  [/financial services|finance/i, "Money"],
  [/banking/i, "Banks"],
  [/foreign/i, "World"],
  [/judiciary/i, "Courts"],
  [/natural resources/i, "Nature"],
  [/environment/i, "Earth"],
  [/oversight/i, "Watchdog"],
  [/science|commerce/i, "Science"],
  [/transportation/i, "Roads"],
  [/small business/i, "Business"],
  [/budget/i, "Budget"],
  [/ethics/i, "Ethics"],
  [/aging/i, "Aging"],
  [/joint economic/i, "Economy"],
  [/library/i, "Library"],
  [/printing/i, "Printing"],
  [/europe/i, "Europe"],
  [/rules/i, "Rules"],
];
function tinyName(name: string, short: string): string {
  return PLAIN_NAMES.find(([pattern]) => pattern.test(name))?.[1] ?? short.split(/\s+/)[0];
}

export class WorldScene extends Phaser.Scene {
  /** The map: read by the code that wires the inside of a building to its site. */
  layout!: Layout;
  private bills = new Map<string, Bill>();
  private members = new Map<string, Member>();
  private finalSite = new Map<string, string>();
  private currentSite = new Map<string, string | null>();
  private atSite = new Map<string, string[]>();
  private docks = new Map<string, DockView>();
  private siteViews = new Map<string, SiteView>();
  /** Legislators out on the map carrying a bill. Everyone else is inside their chamber. */
  private memberSprites = new Map<string, Phaser.GameObjects.Image>();
  private hints: Phaser.GameObjects.Text[] = [];
  private inside: string | null = null;
  /** The place plus the meeting being re-staged there, if any. */
  private view: string | null = null;
  private belts: { sprite: Phaser.GameObjects.TileSprite; direction: number }[] = [];
  private ring!: Phaser.GameObjects.Image;
  private outline!: Phaser.GameObjects.Graphics;
  private movers = new Set<Phaser.GameObjects.Container>();
  private walkers = new Map<string, Walker>();
  private timers: Phaser.Time.TimerEvent[] = [];
  private selected: Target | null = null;
  private filter: Filter = { party: "", policyArea: "", stage: "", dead: false };
  private landmarks: Landmark[] = [];
  private lastZoom = -1;
  private pinch = 0;
  private replaying = false;

  constructor(
    private world: World,
    private hooks: SceneHooks,
    private makeLayout: (world: World) => Layout = (world) => buildLayout(world.committees),
  ) {
    super("world");
  }

  // ── Setup ──────────────────────────────────────────────────────────────────

  create() {
    this.layout = this.makeLayout(this.world);
    const grave = this.layout.graveyard ?? { fates: ["v", "f"], site: "memorial" };
    for (const member of this.world.members) this.members.set(member.id, member);
    for (const bill of this.world.bills) {
      this.bills.set(bill.id, bill);
      // A bill stopped by an event (a veto, a lost vote) is laid at the memorial; the rest stay where they stood.
      const stopped = Boolean(bill.fate && grave.fates.includes(bill.fate));
      const key = stopped ? grave.site : this.siteKeyOf(locKey(bill.loc), bill.loc.chamber)!;
      this.finalSite.set(bill.id, key);
      this.currentSite.set(bill.id, key);
    }

    this.makeTextures();
    // Woods all round the map, far enough out to fill the widest screen.
    const woods = 4096;
    this.add
      .tileSprite(-woods, -woods, MAP_W * TILE + woods * 2, MAP_H * TILE + woods * 2, "forest")
      .setOrigin(0)
      .setDepth(DEPTH.ground - 1);
    this.add.image(0, 0, "ground").setOrigin(0).setDepth(DEPTH.ground);
    this.calmWoods();
    this.makeBelts();
    this.makeSites();
    this.makeLandmarks();
    this.outline = this.add.graphics().setDepth(DEPTH.ring);
    this.ring = this.add.image(0, 0, "ring").setDepth(DEPTH.ring).setVisible(false);
    this.tweens.add({ targets: this.ring, scale: 1.25, duration: 500, yoyo: true, repeat: -1 });
    this.rebuildOccupancy();
    this.makeCamera();
    this.hooks.onReady();
  }

  /** Captions for the signs of the times: shown while the pointer is over one, and for a few seconds after a tap. */
  private makeLandmarks() {
    if (!this.landmarks.length) return;
    const caption = this.text(0, 0, "", 12).setOrigin(0.5, 1).setDepth(DEPTH.label + 1).setVisible(false);
    caption.setWordWrapWidth(230);
    let hide: Phaser.Time.TimerEvent | undefined;
    for (const mark of this.landmarks) {
      const zone = this.add.zone(mark.x + mark.size / 2, mark.y + mark.size / 2, mark.size, mark.size).setInteractive({ cursor: "help" });
      const show = () => {
        hide?.remove();
        // The same size on screen at any zoom.
        caption.setText(mark.note).setPosition(mark.x + mark.size / 2, mark.y - 2).setScale(1 / this.cameras.main.zoom).setVisible(true);
      };
      zone.on("pointerover", show);
      zone.on("pointerout", () => caption.setVisible(false));
      zone.on("pointerdown", () => {
        show();
        hide = this.time.delayedCall(5000, () => caption.setVisible(false));
      });
    }
  }

  private makeTextures() {
    const { ground, landmarks } = drawGround(this.layout, ERA[this.world.congress], this.world.congress);
    this.landmarks = landmarks;
    this.textures.addCanvas("ground", ground);
    this.textures.addCanvas("forest", drawForest());
    const sheet = drawMembers(this.world.members);
    const texture = this.textures.addCanvas("members", sheet.canvas)!;
    for (const [id, frame] of sheet.frames) texture.add(id, 0, frame.x, frame.y, frame.w, frame.h);
    this.textures.addCanvas("paper-House", drawPaper(PALETTE.house));
    this.textures.addCanvas("paper-Senate", drawPaper(PALETTE.senate));
    this.textures.addCanvas("paper-Order", drawPaper(PALETTE.gold));
    this.textures.addCanvas("crate", drawCrate());
    this.textures.addCanvas("robot", drawRobot());
    this.textures.addCanvas("belt", drawBelt());
    this.textures.addCanvas("ring", drawRing());
    const badges = drawBadges();
    const badgeTexture = this.textures.addCanvas("badges", badges.canvas)!;
    for (let n = 1; n < 100; n++) {
      const frame = badges.frame(n);
      badgeTexture.add(String(n), 0, frame.x, frame.y, frame.w, frame.h);
    }
  }

  private makeBelts() {
    for (const belt of Object.values(this.layout.conveyors)) {
      if (!belt) continue;
      const x1 = Math.min(belt.from.x, belt.to.x) * TILE;
      const width = Math.abs(belt.to.x - belt.from.x) * TILE;
      const sprite = this.add
        .tileSprite(x1, belt.from.y * TILE - 6, width, 12, "belt")
        .setOrigin(0)
        .setDepth(DEPTH.belt);
      const direction = belt.to.x > belt.from.x ? 1 : -1;
      sprite.setFlipX(direction < 0);
      this.belts.push({ sprite, direction });
    }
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

  private makeSites() {
    for (const site of this.layout.sites.values()) {
      const px = site.rect.x * TILE;
      const py = site.rect.y * TILE;
      const pw = site.rect.w * TILE;
      const major = site.style !== "committee";
      const label = this.text(px + pw / 2, py + (site.style === "chamber" ? 34 : 10), site.short, major ? 11 : 9)
        .setOrigin(0.5, 0)
        .setWordWrapWidth(pw + 20);
      // The count sits low on the building, under its name, so the two do not cover each other.
      const count = this.text(px + pw / 2, py + site.rect.h * TILE * (major && site.style !== "chamber" ? 0.95 : 0.5), "", 13, PALETTE.yellow).setOrigin(0.5);
      this.siteViews.set(site.key, { site, label, count, major, tiny: major ? undefined : tinyName(site.label, site.short), icon: this.add.image(0, 0, site.wing === "Senate" ? "paper-Senate" : "paper-House").setDepth(DEPTH.label).setVisible(false) });

      // Clicking the building (or its dock) lists what is inside.
      if (site.style === "construction") continue; // a placeholder: nothing to open
      const zone = this.add
        .zone(px, py, pw, (site.rect.h + 1) * TILE)
        .setOrigin(0)
        .setDepth(DEPTH.zone)
        .setInteractive({ cursor: "pointer" });
      zone.setData("target", { type: "site", id: site.key } satisfies Target);
    }
    for (const chamber of ["House", "Senate"] as const) {
      const rect = this.layout.chambers[chamber];
      if (!rect) continue;
      const total = this.world.members.filter((m) => m.chamber === chamber && !m.left).length;
      this.hints.push(
        this.text((rect.x + rect.w / 2) * TILE, (rect.y - 0.6) * TILE, `${this.chamberName(chamber).toUpperCase()} · ${total} members`, 12).setOrigin(0.5, 1),
      );
    }
  }

  private makeCamera() {
    const camera = this.cameras.main;
    const pad = 900; // room to centre the map in a tall or wide window
    camera.setBounds(-pad, -pad, MAP_W * TILE + pad * 2, MAP_H * TILE + pad * 2);
    camera.setRoundPixels(true);
    this.openingView(0);
    this.scale.on("resize", (size: Phaser.Structs.Size, _base: unknown, _display: unknown, previousWidth: number, previousHeight: number) => {
      // Keep looking at the same spot when the window (or the panel) changes size.
      if (camera.panEffect.isRunning && this.selected) this.select(this.selected);
      else {
        camera.scrollX -= (size.width - previousWidth) / 2;
        camera.scrollY -= (size.height - previousHeight) / 2;
      }
      this.applyLod(true);
    });

    this.input.addPointer(1);
    this.input.on("pointermove", (pointer: Phaser.Input.Pointer) => {
      const a = this.input.pointer1;
      const b = this.input.pointer2;
      if (a.isDown && b.isDown) {
        const distance = Phaser.Math.Distance.Between(a.x, a.y, b.x, b.y);
        if (this.pinch > 0) this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, camera.zoom * (distance / this.pinch));
        this.pinch = distance;
        return;
      }
      this.pinch = 0;
      if (!pointer.isDown) return;
      camera.scrollX -= (pointer.x - pointer.prevPosition.x) / camera.zoom;
      camera.scrollY -= (pointer.y - pointer.prevPosition.y) / camera.zoom;
    });
    this.input.on("pointerup", () => (this.pinch = 0));
    this.input.on("wheel", (pointer: Phaser.Input.Pointer, _over: unknown, _dx: number, dy: number) => {
      this.zoomAt(pointer.x, pointer.y, camera.zoom * (dy > 0 ? 0.88 : 1.14));
    });
    this.input.on("gameobjectup", (pointer: Phaser.Input.Pointer, object: Phaser.GameObjects.GameObject) => {
      // Phaser hears mouse-up on the whole window, so ignore clicks that began on the panel or HUD.
      if (pointer.downElement !== this.game.canvas || pointer.upElement !== this.game.canvas) return;
      if (pointer.getDistance() > 8) return;
      const target = object.getData("target") as Target | undefined;
      if (target) this.select(target, false);
    });
  }

  // ── Camera ─────────────────────────────────────────────────────────────────

  private zoomAt(screenX: number, screenY: number, zoom: number) {
    const camera = this.cameras.main;
    const next = Phaser.Math.Clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const before = camera.getWorldPoint(screenX, screenY);
    camera.setZoom(next);
    camera.preRender();
    const after = camera.getWorldPoint(screenX, screenY);
    camera.scrollX += before.x - after.x;
    camera.scrollY += before.y - after.y;
  }

  zoomBy(factor: number) {
    if (this.inside) return this.interior.zoomBy(factor);
    const camera = this.cameras.main;
    this.zoomAt(camera.width / 2, camera.height / 2, camera.zoom * factor);
  }

  fitWorld(duration = 500) {
    if (this.inside) return this.interior.fit(duration);
    this.flyTo((MAP_W * TILE) / 2, (MAP_H * TILE) / 2, this.fitZoom(), duration);
  }

  /** The zoom at which the whole map fits the screen. */
  private fitZoom(): number {
    const camera = this.cameras.main;
    return Phaser.Math.Clamp(Math.min(camera.width / (MAP_W * TILE), camera.height / (MAP_H * TILE)), MIN_ZOOM, MAX_ZOOM);
  }

  /**
   * Where a visit starts: close enough that the bills show as papers and the people at their own size, on the heart of
   * the campus (the White House, the two chambers' doors, the calendars, the first committees). The rest of the map is
   * a zoom out away, and "Fit to screen" shows all of it.
   */
  private openingView(duration = 500) {
    const camera = this.cameras.main;
    // The heart of the map, whole: the buildings across the top, the chambers, their inboxes and calendars, and the mall.
    const core = [...this.layout.sites.values()].filter((site) => CORE_STYLES.includes(site.style));
    const left = Math.min(...core.map((site) => site.rect.x)) - 1;
    const right = Math.max(...core.map((site) => site.rect.x + site.rect.w)) + 1;
    const top = Math.min(...core.map((site) => site.rect.y));
    const bottom = Math.max(...core.map((site) => site.lane)) + 1;
    const hud = 100; // the title card and buttons over the top of the map, in screen pixels
    const foot = 130; // the hint and the date at its foot
    const zoom = Phaser.Math.Clamp(Math.min(camera.width / ((right - left) * TILE), (camera.height - hud - foot) / ((bottom - top) * TILE)), this.fitZoom(), 1);
    const viewTop = top * TILE - hud / zoom;
    this.flyTo(((left + right) / 2) * TILE, viewTop + camera.height / zoom / 2, zoom, duration);
  }

  /** Bring a building into view on the map, without selecting it. */
  lookAt(siteKey: string) {
    const site = this.layout.sites.get(siteKey);
    if (!site) return;
    if (this.inside) this.leave();
    this.flyTo((site.rect.x + site.rect.w / 2) * TILE, (site.rect.y + site.rect.h / 2) * TILE, 2);
  }

  private flyTo(x: number, y: number, zoom: number, duration = 600) {
    const camera = this.cameras.main;
    if (duration <= 0) {
      camera.setZoom(zoom);
      camera.centerOn(x, y);
      return;
    }
    camera.pan(x, y, duration, "Sine.easeInOut", true);
    camera.zoomTo(zoom, duration, "Sine.easeInOut", true);
  }

  // ── Bills at their sites ───────────────────────────────────────────────────

  private matchesBill(bill: Bill): boolean {
    const f = this.filter;
    if (f.policyArea && bill.policy_area !== f.policyArea) return false;
    if (f.stage && bill.loc.kind !== f.stage) return false;
    if (f.dead && !bill.fate) return false;
    if (f.party && this.members.get(bill.sponsor)?.party !== f.party) return false;
    return true;
  }

  private matchesMember(member: Member): boolean {
    return !this.filter.party || member.party === this.filter.party;
  }

  private filtering(): boolean {
    return Boolean(this.filter.party || this.filter.policyArea || this.filter.stage || this.filter.dead);
  }

  private rebuildOccupancy() {
    this.atSite.clear();
    for (const [id, key] of this.currentSite) {
      if (!key) continue;
      if (!this.atSite.has(key)) this.atSite.set(key, []);
      this.atSite.get(key)!.push(id);
    }
    for (const key of this.layout.sites.keys()) this.placeDock(key);
  }

  billsAt(siteKey: string): Bill[] {
    const list = (this.atSite.get(siteKey) ?? []).map((id) => this.bills.get(id)!);
    return list.sort(
      (a, b) =>
        Number(this.matchesBill(b)) - Number(this.matchesBill(a)) || b.last_action.date.localeCompare(a.last_action.date) || a.id.localeCompare(b.id),
    );
  }

  private placeDock(siteKey: string) {
    const site = this.layout.sites.get(siteKey)!;
    const old = this.docks.get(siteKey);
    old?.papers.forEach((paper) => paper.destroy());
    old?.crate?.destroy();
    old?.more?.destroy();

    const list = this.billsAt(siteKey);
    const view: DockView = { papers: [] };
    const y = site.dock.y * TILE + 9;
    const shown = list.slice(0, site.capacity);
    const startX = site.dock.x * TILE + 8;
    shown.forEach((bill, index) => {
      const paper = this.add
        .image(startX + index * 12, y, paperOf(bill))
        .setDepth(DEPTH.dock)
        .setInteractive(new Phaser.Geom.Rectangle(-2, -3, 13, 17), Phaser.Geom.Rectangle.Contains);
      paper.input!.cursor = "pointer";
      paper.setData("target", { type: "bill", id: bill.id } satisfies Target);
      paper.setData("bill", bill.id);
      if (this.filtering() && !this.matchesBill(bill)) paper.setAlpha(0.25);
      view.papers.push(paper);
    });
    if (list.length > shown.length) {
      const cx = site.dock.x * TILE + site.dock.w * TILE - 10;
      view.crate = this.add.image(cx, y, "crate").setDepth(DEPTH.dock);
      view.more = this.text(cx, y - 8, `+${list.length - shown.length}`, 7).setOrigin(0.5, 1);
      view.more.setScale(Math.max(1, 13 / (7 * this.cameras.main.zoom))).setBackgroundColor("rgba(46, 42, 68, 0.8)").setPadding(2, 0, 2, 0);
    }
    this.docks.set(siteKey, view);

    const siteView = this.siteViews.get(siteKey)!;
    let matching = this.filtering() ? list.filter((bill) => this.matchesBill(bill)).length : list.length;
    // The memorial stands for every dead bill of the Congress, not only the ones laid at its door.
    if (site.style === "memorial" && !this.filtering()) matching = Object.values(this.world.counts.dead ?? {}).reduce((sum, n) => sum + n, 0) || matching;
    // A committee with nothing before it says so with a quiet 0, rather than looking switched off.
    // A committee with nothing before it says so with a quiet 0, so the gap does not look like missing data.
    siteView.count.setText(matching > 0 ? matching.toLocaleString() : siteView.major ? "" : "0");
    this.applyLod(true);
  }

  private moveBill(billId: string, to: string | null) {
    const from = this.currentSite.get(billId) ?? null;
    if (from) {
      const list = this.atSite.get(from);
      if (list) list.splice(list.indexOf(billId), 1);
      this.placeDock(from);
    }
    this.currentSite.set(billId, to);
    if (to) {
      if (!this.atSite.has(to)) this.atSite.set(to, []);
      this.atSite.get(to)!.push(billId);
      this.placeDock(to);
    }
    if (this.selected?.type === "bill" && this.selected.id === billId) this.drawSelection();
  }

  siteOf(billId: string): Site | undefined {
    const key = this.currentSite.get(billId) ?? this.finalSite.get(billId);
    return key ? this.layout.sites.get(key) : undefined;
  }

  siteByKey(key: string): Site | undefined {
    return this.layout.sites.get(key);
  }

  // ── Selection and filters ──────────────────────────────────────────────────

  select(target: Target | null, fly = true) {
    if (target) this.picked = true;
    this.selected = target;
    // Go to wherever the thing is: legislators are inside their chamber unless they are out carrying a bill.
    if (target?.type === "member") {
      // A click on someone inside a building selects them where they are; anything else goes to their chamber.
      const chamber = this.members.get(target.id)?.chamber;
      if (this.memberSprites.has(target.id)) this.leave();
      else if (fly && (chamber === "House" || chamber === "Senate")) this.enter(chamber);
      else if (fly && this.layout.enterable?.length && this.members.has(target.id)) this.enter(this.layout.enterable[0]);
    } else if (target?.type === "site" && this.layout.enterable?.includes(target.id)) this.enter(target.id);
    else if (target?.type === "site" && target.id.startsWith("floor:")) this.enter(target.id.endsWith("Senate") ? "Senate" : "House");
    else if (target?.type === "site" && target.id.startsWith("committee:")) this.enter(target.id.slice("committee:".length));
    else if (target?.type === "site" && this.layout.sites.get(target.id)?.travel) return this.hooks.onTravel(this.layout.sites.get(target.id)!.travel!);
    else if (target) this.leave();
    this.drawSelection();
    this.interior.setSelected(target?.type === "member" ? target.id : null);
    this.hooks.onSelect(target);
    if (!target || !fly) return;
    if (this.inside) {
      if (target.type === "member") this.interior.focus(target.id);
      return;
    }
    // Close enough to see the paper, far enough to see the building it waits at and the street around it.
    const zoomIn = Math.max(this.cameras.main.zoom, 1.35);
    if (target.type === "member") {
      const sprite = this.memberSprites.get(target.id);
      if (sprite) this.flyTo(sprite.x, sprite.y - 12, Math.max(zoomIn, 2.6));
    } else if (target.type === "bill") {
      // Centre on the sheet itself when it is one of those laid out, otherwise on its building's dock.
      const site = this.siteOf(target.id);
      const paper = site ? this.docks.get(site.key)?.papers.find((sheet) => sheet.getData("bill") === target.id) : undefined;
      if (paper) this.flyTo(paper.x, paper.y - 24, zoomIn);
      else if (site) this.flyTo(anchorOf(site).x, anchorOf(site).y - 30, zoomIn);
    } else {
      const site = this.layout.sites.get(target.id);
      if (site) this.flyTo((site.rect.x + site.rect.w / 2) * TILE, (site.rect.y + site.rect.h / 2) * TILE, zoomIn);
    }
  }

  // ── Going inside the chambers ──────────────────────────────────────────────

  private get interior(): InteriorScene {
    return this.scene.get("interior") as InteriorScene;
  }

  get place(): string | null {
    return this.inside;
  }

  /** Go inside a chamber ("House", "Senate") or a committee's room (its code). */
  enter(place: string, meetingId?: string) {
    const view = meetingId ? `${place}@${meetingId}` : place;
    if (this.view === view) return;
    if (this.replaying) this.skipReplay();
    if (this.inside) this.scene.stop("interior");
    this.inside = place;
    this.view = view;
    // The scene changes over on the next frame; until then it must queue, not act on, what it is told.
    this.interior.ready = false;
    const hall = this.layout.enterable?.includes(place) ?? false; // a building of another world, entered like a chamber
    const chamber = place === "House" || place === "Senate" || hall;
    const site = this.layout.sites.get(hall ? place : chamber ? `floor:${place}` : `committee:${place}`);
    if (site) {
      // Leave the map looking at this building, so coming back out lands beside it.
      const x = (site.rect.x + site.rect.w / 2) * TILE;
      const y = (site.rect.y + site.rect.h / 2) * TILE;
      if (!this.cameras.main.worldView.contains(x, y)) this.flyTo(x, y, chamber ? 0.9 : 2, 0);
    }
    this.scene.sleep();
    if (chamber) {
      // A building of another world can stage one of its items: an argument in the Courtroom.
      const staged = hall && meetingId ? (this.layout.staged?.(meetingId) ?? null) : null;
      this.scene.launch("interior", { place, sitting: Boolean(staged) });
      this.hooks.onPlace({ place, label: `the ${hall ? (site?.label ?? place) : this.chamberName(place)}`, note: staged ?? "the comings and goings are animation" });
      return;
    }
    const label = site ? `the ${site.label}${this.layout.names ? " committee room" : ""}` : "the committee room";
    this.hooks.onPlace({ place, label, note: "opening the room…" });
    let unbuilt = false; // a finished Congress whose committee records are not published yet
    void loadCommittees()
      .then((file) => file.committees[place], () => ((unbuilt = !!this.world.final), undefined))
      .then((info) => {
        if (this.view !== view) return; // the visitor has moved on
        const meeting = info && (meetingId ? info.meetings.find((entry) => entry.id === meetingId) : liveMeeting(info));
        this.scene.launch("interior", {
          place,
          committee: {
            code: place,
            name: site?.label ?? info?.name ?? place,
            chamber: info?.chamber ?? site?.wing ?? "House",
            seats: info?.members ?? [],
            session: meeting ? { id: meeting.id, witnesses: meeting.n_witnesses } : null,
            council: this.layout.council === place,
            flags: this.layout.flags,
          },
        });
        const note = !meeting
          ? this.layout.council === place ? "the comings and goings are animation" : unbuilt ? `this ${this.layout.period ?? "Congress"}’s committee records are not published yet` : this.world.final ? `this ${this.layout.period ?? "Congress"} has ended` : "not meeting right now"
          : meetingId
            ? `re-staging the ${meeting.type.toLowerCase()} of ${meetingTime(meeting).split(",").slice(0, 2).join(",")}`
            : "in session now";
        this.hooks.onPlace({ place, label, note });
      });
  }

  /** Where a member's figure is right now, in a few words. */
  whereIs(memberId: string): string {
    if (this.memberSprites.has(memberId)) return "Out on the map, carrying a bill";
    if (this.layout.council && this.members.get(memberId)?.left) return "No longer on the body";
    const hall = this.layout.enterable?.[0];
    const chamber = this.chamberName(this.members.get(memberId)?.chamber ?? "") || (hall ? (this.layout.sites.get(hall)?.label ?? "building") : "Capitol");
    const inside = this.inside ? this.interior.whereIs(memberId) : null;
    if (!inside) return this.members.get(memberId)?.group === "In memory" ? `On a plaque in the ${chamber}` : `In the ${chamber}`;
    const building = this.inside === "House" || this.inside === "Senate" ? this.chamberName(this.inside) : (this.layout.sites.get(this.inside!)?.short ?? this.layout.sites.get(`committee:${this.inside}`)?.short ?? "Committee");
    return `${building} · ${inside}`;
  }

  /** Show a committee's room as it would have been for one of its meetings. */
  stage(code: string, meetingId: string) {
    this.enter(code, meetingId);
  }

  leave() {
    if (!this.inside || this.layout.council) return; // a world that is one room has nowhere else
    this.inside = null;
    this.view = null;
    this.interior.ready = false;
    this.scene.stop("interior");
    this.scene.wake();
    this.hooks.onPlace(null);
  }

  private drawSelection() {
    this.outline.clear();
    this.ring.setVisible(false);
    this.pointer?.setVisible(false);
    if (this.lifted?.active) this.lifted.setScale(1).setDepth(this.lifted.getData("depth") ?? DEPTH.dock);
    this.lifted = undefined;
    const target = this.selected;
    if (!target) return;
    const frame = (site: Site, width = 2) => {
      this.outline.lineStyle(width, 0xffd84a, 1);
      this.outline.strokeRect(site.rect.x * TILE - 4, site.rect.y * TILE - 4, site.rect.w * TILE + 8, (site.rect.h + 1) * TILE + 8);
    };
    if (target.type === "member") {
      const sprite = this.memberSprites.get(target.id);
      if (sprite) this.ring.setPosition(sprite.x, sprite.y - 2).setVisible(true);
      const keys = new Set<string>();
      for (const bill of this.bills.values()) {
        if (bill.sponsor !== target.id) continue;
        const key = this.currentSite.get(bill.id);
        if (key) keys.add(key);
      }
      for (const key of keys) frame(this.layout.sites.get(key)!, 1);
    } else if (target.type === "bill") {
      const key = this.currentSite.get(target.id);
      const paper = key ? this.docks.get(key)?.papers.find((p) => p.getData("bill") === target.id) : undefined;
      if (paper) {
        // The bill being read stands up out of its pile, twice its size, with an arrow over it.
        this.ring.setPosition(paper.x, paper.y + 4).setVisible(true);
        paper.setData("depth", paper.depth).setScale(2.6).setDepth(DEPTH.label - 1);
        this.lifted = paper;
        this.pointer ??= this.text(0, 0, "▼", 16, PALETTE.yellow).setOrigin(0.5, 1);
        this.pointer.setPosition(paper.x, paper.y - 16).setScale(15 / (16 * this.cameras.main.zoom)).setVisible(true);
      } else if (key) frame(this.layout.sites.get(key)!);
    } else {
      const site = this.layout.sites.get(target.id);
      if (site) frame(site);
    }
  }

  setFilter(filter: Filter) {
    this.filter = filter;
    for (const [id, sprite] of this.memberSprites) sprite.setAlpha(this.matchesMember(this.members.get(id)!) ? 1 : 0.25);
    this.interior.setFilter(filter.party);
    for (const key of this.layout.sites.keys()) this.placeDock(key);
    this.drawSelection();
  }

  // ── Level of detail ────────────────────────────────────────────────────────

  private applyLod(force = false) {
    const zoom = this.cameras.main.zoom;
    if (!force && Math.abs(zoom - this.lastZoom) < 0.001) return;
    this.lastZoom = zoom;
    // Far out (the whole map) each building shows a count; from the opening view in, the papers themselves show, with
    // the count beside them until the camera is close enough to see every sheet.
    const showPapers = zoom >= 0.55;
    const showCounts = zoom < 1.1;
    // Text keeps one size on screen, whatever the zoom: `onScreen(px, base)` is the scale that draws a font of `base` at `px`.
    // What a newcomer needs (the chambers, the counts, the big buildings) is drawn large; close up it grows a little more.
    const onScreen = (px: number, base: number) => px / (base * zoom);
    const near = Phaser.Math.Clamp(zoom, 0.33, 1.2); // 0.33 when the whole map is on screen
    const grow = 1 + (near - 0.33) * 0.35;

    for (const view of this.docks.values()) {
      view.papers.forEach((paper) => paper.setVisible(showPapers));
      view.crate?.setVisible(showPapers);
      view.more?.setVisible(zoom >= 1.1);
    }
    for (const hint of this.hints) hint.setScale(onScreen(17 * grow, 12));
    for (const view of this.siteViews.values()) {
      const isChamber = view.site.style === "chamber";
      const pw = view.site.rect.w * TILE;
      if (view.major) {
        // A building too small on screen for its name keeps only its count until the camera comes closer.
        const scale = onScreen(15 * grow, 11);
        // Far out, the small buildings on the mall stand too close for names: their counts stay, and the panel names them.
        const crowded = !showPapers && ["inbox", "archive", "hall", "conference"].includes(view.site.style);
        const roomy = (pw * zoom >= 40 || showPapers) && !crowded;
        // On a building too short on screen for a name and a count, the name stands above the roof.
        // An inbox is too small for a name and a count on its front: its name stands above its roof at every zoom.
        const short = view.site.style === "inbox" || (!showPapers && view.count.text !== "" && view.site.rect.h * TILE * zoom < 34);
        const py = view.site.rect.y * TILE;
        view.label.setOrigin(0.5, short ? 1 : 0).setY(short ? py - 1 : py + (view.site.style === "chamber" ? 34 : 10));
        view.label.setVisible(!isChamber && roomy).setScale(scale);
      } else {
        // A committee's name: far out, one word under the building, shrunk to its width so neighbours do not run
        // together; close up, the full name on its roof.
        const far = !showPapers;
        // Close up, the full name if it fits on one line across the roof; otherwise the plain word.
        const text = far || showCounts || view.site.short.length > 16 ? view.tiny! : view.site.short;
        if (view.label.text !== text) view.label.setText(text);
        let scale = onScreen(far ? 12.5 : 11.5 * grow, 9);
        if (far) {
          view.label.setWordWrapWidth(null).setScale(1);
          // Every plain name is short enough for its building at this size: none is squeezed.
          scale = onScreen(12.5, 9);
          view.label.setPosition(view.site.rect.x * TILE + pw / 2, (view.site.rect.y + view.site.rect.h) * TILE + 2);
        } else {
          view.label.setWordWrapWidth((pw - 6) / scale).setPosition(view.site.rect.x * TILE + pw / 2, view.site.rect.y * TILE + 10);
        }
        view.label.setVisible(true).setScale(scale);
        // Far out, the word sits on a dark pill under the building, so it can be read over grass and roofs alike.
        view.label.setBackgroundColor(far ? "rgba(46, 42, 68, 0.72)" : "").setPadding(far ? 2 : 0, 0, far ? 2 : 0, 0);
      }
      // The memorial's count is of bills that are over: it is drawn smaller and paler than the counts of bills still moving.
      const over = view.site.style === "memorial";
      const counting = showCounts && view.count.text !== "";
      // A busier building has a bigger number, so the eye goes to where the bills are.
      const n = Number(view.count.text.replace(/\D/g, "")) || 0;
      // Committees are many and come below the stages a bill passes through, so their numbers are a size smaller.
      const none = n === 0;
      const px = none ? 14 : over ? 18 : view.major ? 17 + Math.min(9, Math.log2(n + 1) * 1.4) : 13 + Math.min(12, Math.log2(n + 1) * 2.2);
      // A committee's few bills are counted in cream, its many in yellow: the big piles are what jumps out.
      view.count.setVisible(counting).setScale(onScreen(px, 13)).setColor(none ? "#ffffff" : !view.major && n < 5 ? "#f6f0dc" : PALETTE.yellow);
      // The stages every bill passes through (calendars, the conference, the White House...) wear their count on a dark
      // sign; the many committees have the bare number. The path stands out from the grid.
      view.count.setBackgroundColor(view.major && !over ? "rgba(46, 42, 68, 0.85)" : "").setPadding(view.major && !over ? 3 : 0, 0, view.major && !over ? 3 : 0, 0);
      const papered = counting && !over && !none && view.major; // a committee's number needs no paper beside it: the hint says what it counts
      const shift = papered ? onScreen(10, 1) : 0; // room for the paper on the count's left
      view.count.setX(view.site.rect.x * TILE + pw / 2 + shift);
      // A committee's count sits mid-roof far out (its name is under the building), and low on the front closer in,
      // under the name on its roof.
      if (!view.major) view.count.setY((view.site.rect.y + view.site.rect.h * (showPapers ? 0.72 : 0.5)) * TILE);
      // A chamber's count, of the bills on its floor, stands on its front steps.
      if (isChamber) view.count.setY((view.site.rect.y + view.site.rect.h * 0.84) * TILE);
      view.icon
        .setVisible(papered)
        .setScale(onScreen(21, 11)) // a sheet as tall as the number: the count is of papers
        .setPosition(view.count.x - view.count.displayWidth / 2 - onScreen(11, 1), view.count.y);
    }
    this.actorScale = Phaser.Math.Clamp(2.4 / zoom, 1, 7.5);
    this.placeSignposts(showPapers && showCounts, zoom);
    this.shadeIdle(!showPapers);
  }

  /**
   * A soft green wash over the woods round the buildings: the trees are scenery, and at full strength their pattern
   * drowned out the people and papers that are the point of the map.
   */
  private calmWoods() {
    const sites = [...this.layout.sites.values()];
    if (!sites.length) return;
    const left = (Math.min(...sites.map((site) => site.rect.x)) - 2) * TILE;
    const top = (Math.min(...sites.map((site) => site.rect.y)) - 2) * TILE;
    const right = (Math.max(...sites.map((site) => site.rect.x + site.rect.w)) + 2) * TILE;
    const bottom = (Math.max(...sites.map((site) => site.rect.y + site.rect.h)) + 3) * TILE;
    const far = 5000;
    this.add
      .graphics()
      .setDepth(DEPTH.ground + 0.5)
      .fillStyle(0x6fa85f, 0.62)
      .fillRect(-far, -far, MAP_W * TILE + far * 2, top + far)
      .fillRect(-far, bottom, MAP_W * TILE + far * 2, far + MAP_H * TILE)
      .fillRect(-far, top, left + far, bottom - top)
      .fillRect(right, top, MAP_W * TILE + far - right, bottom - top);
  }

  /** Until a visitor first picks something, the two chambers glow: the place to start. */
  private beckon?: Phaser.GameObjects.Graphics;
  private picked = false;
  private guide?: Phaser.GameObjects.Text;
  private guideSince?: number;
  private drawBeckon(time: number) {
    // The words for a first visit stay a little while, then step aside even if nothing has been clicked.
    this.guideSince ??= time;
    if (time - this.guideSince > 12000) this.guide?.setVisible(false);
    if (this.picked || this.inside) {
      this.beckon?.clear();
      this.guide?.setVisible(false);
      return;
    }
    // Words for a first visit, kept at the foot of the screen above the date: what to do, and what there is to see.
    this.guide ??= this.text(0, 0, "", 12)
      .setOrigin(0.5, 1)
      .setStroke(PALETTE.ink, 0)
      .setBackgroundColor("rgba(46, 42, 68, 0.85)")
      .setPadding(10, 6, 10, 6)
      .setLineSpacing(4)
      .setDepth(DEPTH.label + 2);
    const camera = this.cameras.main;
    const close = camera.zoom > this.fitZoom() * 1.4;
    const words = close
      ? "Click a building to look inside. The papers are bills waiting there.\nZoom out (−) or press Fit to screen to see every committee."
      : "Click a building to look inside.\nEach yellow number is a pile of bills; gold frames mark the busiest committees.";
    if (this.guide.text !== words) this.guide.setText(words);
    const view = camera.worldView;
    // Close up it sits at the foot, over the lawn under the calendars; far out, at the head, over the woods above the map.
    if (time - this.guideSince > 12000) return;
    this.guide
      .setOrigin(0.5, close ? 1 : 0)
      .setVisible(true)
      .setScale(15 / (12 * camera.zoom))
      .setPosition(view.centerX, close ? view.bottom - 76 / camera.zoom : view.top + 128 / camera.zoom);
    this.beckon ??= this.add.graphics().setDepth(DEPTH.ring);
    const alpha = 0.75 + 0.25 * Math.sin(time / 300);
    const width = 4 / this.cameras.main.zoom;
    this.beckon.clear().lineStyle(width, 0xffd84a, alpha);
    for (const chamber of ["House", "Senate"] as const) {
      const rect = this.layout.chambers[chamber];
      if (rect) this.beckon.strokeRoundedRect(rect.x * TILE - 6, rect.y * TILE - 6, rect.w * TILE + 12, rect.h * TILE + 12, 10);
    }
  }

  /**
   * Signs on the road under each calendar, from the opening view in, for what lies below it out of sight: so many bills
   * in that chamber's committees, and so many at its desk waiting to be sent to one.
   */
  private signposts = new Map<string, Phaser.GameObjects.Text>();
  private placeSignposts(on: boolean, zoom: number) {
    for (const wing of ["House", "Senate"] as const) {
      const calendar = this.layout.sites.get(`calendar:${wing}`);
      if (!calendar) continue;
      let sign = this.signposts.get(wing);
      if (!sign) {
        sign = this.text(0, 0, "", 12, PALETTE.yellow)
          .setOrigin(0.5, 0)
          .setStroke(PALETTE.ink, 0)
          .setBackgroundColor("rgba(46, 42, 68, 0.85)")
          .setPadding(8, 3, 8, 3);
        this.signposts.set(wing, sign);
      }
      const number = (text: string) => Number(text.replace(/\D/g, "")) || 0;
      let inCommittee = 0;
      for (const view of this.siteViews.values()) if (!view.major && view.site.wing === wing) inCommittee += number(view.count.text);
      const atDesk = number(this.siteViews.get(`referral_desk:${wing}`)?.count.text ?? "");
      const bills = (n: number) => `${n.toLocaleString()} ${n === 1 ? "bill" : "bills"}`;
      const parts = [inCommittee ? `${bills(inCommittee)} in committee` : "", atDesk ? `${atDesk.toLocaleString()} at the desk` : ""].filter(Boolean);
      const words = parts.length ? `▼ ${parts.join(" · ")}` : "";
      if (sign.text !== words) sign.setText(words);
      sign
        .setVisible(on && words !== "")
        .setScale(14 / (12 * zoom))
        .setPosition((calendar.rect.x + calendar.rect.w / 2) * TILE, (calendar.lane + 1.6) * TILE);
    }
  }

  /** A veil over the committees with no bills, far out, so the busy ones stand forward. */
  private idleShade?: Phaser.GameObjects.Graphics;
  private shadeIdle(on: boolean) {
    this.idleShade ??= this.add.graphics().setDepth(DEPTH.dock + 1);
    this.idleShade.clear();
    // The three committees with the most bills wear a gold frame: where to look first in the grid.
    const busiest = on
      ? [...this.siteViews.values()]
          .filter((view) => !view.major && view.count.text !== "" && view.count.text !== "0")
          .sort((a, b) => Number(b.count.text.replace(/\D/g, "")) - Number(a.count.text.replace(/\D/g, "")))
          .slice(0, 3)
      : [];
    this.idleShade.lineStyle(5 / this.cameras.main.zoom, 0xffd84a, 1);
    for (const view of busiest) {
      const { x, y, w, h } = view.site.rect;
      this.idleShade.strokeRect(x * TILE - 3, y * TILE - 3, w * TILE + 6, h * TILE + 6);
    }
    for (const view of this.siteViews.values()) {
      const idle = on && !view.major && view.count.text === "0";
      if (!idle) continue;
      const { x, y, w, h } = view.site.rect;
      this.idleShade.fillStyle(0x24203a, 0.22).fillRect(x * TILE, y * TILE, w * TILE, h * TILE);
    }
  }

  /** The paper of the bill being read, drawn large while it is; and the arrow that points at it. */
  private lifted?: Phaser.GameObjects.Image;
  private pointer?: Phaser.GameObjects.Text;

  /** How much larger than life the people and robots on the move are drawn, so that they can be followed from far out. */
  private actorScale = 1;

  update(time: number, delta: number) {
    for (const belt of this.belts) belt.sprite.tilePositionX -= (delta / 1000) * 40;
    this.drawBeckon(time);
    this.applyLod();
    this.followWalkers();
  }

  // ── Replaying the latest day ───────────────────────────────────────────────

  get hasEvents(): boolean {
    return this.lastDayEvents().length > 0;
  }

  /** Whether the whole period can be replayed, not only its last day. */
  get hasStory(): boolean {
    return (this.world.story?.length ?? 0) > 0;
  }

  get isReplaying(): boolean {
    return this.replaying;
  }

  private lastDayEvents(): MoveEvent[] {
    const events = this.world.events.filter((event) => this.bills.has(event.bill));
    if (!events.length) return [];
    const last = events.reduce((latest, event) => (event.date > latest ? event.date : latest), "");
    return events.filter((event) => event.date === last).sort((a, b) => a.seq - b.seq);
  }

  private stopReplay() {
    this.timers.forEach((timer) => timer.remove());
    this.timers = [];
    for (const mover of this.movers) {
      this.tweens.killTweensOf(mover);
      mover.destroy();
    }
    this.movers.clear();
    for (const id of [...this.walkers.keys()]) this.sendHome(id);
    this.replaying = false;
  }

  /** Jump to today's state. */
  skipReplay() {
    this.stopReplay();
    for (const [id, key] of this.finalSite) this.currentSite.set(id, key);
    this.rebuildOccupancy();
    this.drawSelection();
    this.hooks.onClock(null, 1);
  }

  private siteFor(loc: string | null, billId: string): Site | null {
    const key = this.siteKeyOf(loc, this.bills.get(billId)!.loc.chamber);
    return key ? (this.layout.sites.get(key) ?? null) : null;
  }

  /** The site a location key belongs to, by this world's rules. */
  private siteKeyOf(loc: string | null, chamber: Chamber): string | null {
    return this.layout.siteOf ? this.layout.siteOf(loc) : siteKeyFor(loc, this.layout.sites, chamber);
  }

  /** Events grouped into trips: a legislator carries all their bills between two places in one walk. */
  private planTrips(events: MoveEvent[]): Trip[] {
    const trips: Trip[] = [];
    const shared = new Map<string, Trip>();
    for (const event of events) {
      const from = this.siteFor(event.from, event.bill);
      const to = this.siteFor(event.to, event.bill)!;
      const actor = event.actor && this.homeChamber(event.actor) ? event.actor : null;
      if (actor) {
        const key = `${actor}|${from?.key ?? ""}|${to.key}`;
        const existing = shared.get(key);
        if (existing) {
          existing.bills.push(event.bill);
          continue;
        }
        const trip: Trip = { actor, role: event.actor_role ?? "", from, to, bills: [event.bill] };
        shared.set(key, trip);
        trips.push(trip);
      } else trips.push({ actor: null, role: "", from, to, bills: [event.bill], origin: event.via ? this.layout.sites.get(event.via) : undefined, date: event.date });
    }
    return trips;
  }

  /** Play the last day's movements again, or with `whole` every movement of the period, in the time it took. */
  replay(whole = false) {
    this.leave();
    this.stopReplay();
    const story = whole ? (this.world.story ?? []).filter((event) => this.bills.has(event.bill) && this.siteFor(event.to, event.bill)) : [];
    const events = whole ? story : this.lastDayEvents();
    if (!events.length) return;
    this.replaying = true;
    const day = formatDay(events[0].date);

    // Rewind the bills that moved that day to where they started it.
    for (const [id, key] of this.finalSite) this.currentSite.set(id, key);
    const seen = new Set<string>();
    for (const event of events) {
      if (seen.has(event.bill)) continue;
      seen.add(event.bill);
      this.currentSite.set(event.bill, this.siteFor(event.from, event.bill)?.key ?? null);
    }
    this.rebuildOccupancy();

    const trips = this.planTrips(events);
    const span = whole ? Phaser.Math.Clamp(trips.length * 260, 25000, 100000) : Phaser.Math.Clamp(trips.length * 1100, 6000, 40000);
    // Over a whole period the trips keep the rhythm of the calendar: a quiet month is quiet, a busy week is a rush.
    const firstDay = Date.parse(`${events[0].date}T12:00:00Z`);
    const days = Math.max(1, Date.parse(`${events[events.length - 1].date}T12:00:00Z`) - firstDay);
    const dayStarts: [number, string][] = [];
    const billFree = new Map<string, number>();
    const actorFree = new Map<string, number>();
    let end = 0;
    trips.forEach((trip, index) => {
      const timing = this.tripTiming(trip);
      const onCalendar = whole && trip.date ? ((Date.parse(`${trip.date}T12:00:00Z`) - firstDay) / days) * span : 0;
      const start = Math.max(
        whole ? onCalendar : (index / trips.length) * span,
        ...trip.bills.map((bill) => billFree.get(bill) ?? 0),
        trip.actor ? (actorFree.get(trip.actor) ?? 0) : 0,
      );
      for (const bill of trip.bills) billFree.set(bill, start + timing.delivered + 200);
      if (trip.actor) actorFree.set(trip.actor, start + timing.total + 200);
      end = Math.max(end, start + timing.total);
      if (whole && trip.date) dayStarts.push([onCalendar, trip.date]);
      this.timers.push(this.time.delayedCall(start, () => this.runTrip(trip)));
    });
    const total = end + 700;
    const dated = (at: number) => {
      let shown = events[0].date;
      for (const [start, date] of dayStarts) if (start <= at) shown = date;
      return new Date(`${shown}T12:00:00`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    };
    for (let at = 0; at < total; at += 400) {
      this.timers.push(this.time.delayedCall(at, () => this.hooks.onClock(whole ? dated(at) : day, at / total)));
    }
    this.timers.push(this.time.delayedCall(total, () => this.skipReplay()));
  }

  private pathLength(points: Point[]): number {
    let length = 0;
    for (let i = 1; i < points.length; i++) length += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
    return length;
  }

  /** What a house is called here: "House" is the Assembly in Sacramento. */
  private chamberName(chamber: string): string {
    return this.layout.names?.[chamber as Wing] ?? chamber;
  }

  private homeChamber(memberId: string): Wing | null {
    const chamber = this.members.get(memberId)?.chamber;
    return chamber === "House" || chamber === "Senate" ? chamber : null;
  }

  /** Out of the legislator's chamber door and along the streets to a site. */
  private pathFromSeat(memberId: string, site: Site): Point[] {
    const chamber = this.homeChamber(memberId) ?? "House";
    const rect = this.layout.chambers[chamber]!;
    const door = { x: (rect.x + rect.w / 2) * TILE, y: (rect.y + rect.h) * TILE - 6 };
    const floor = this.layout.sites.get(`floor:${chamber}`)!;
    const points: Point[] = [door, ...(site.key === floor.key ? [anchorOf(floor)] : route(floor, site))];
    return points.filter((point, i) => i === 0 || point.x !== points[i - 1].x || point.y !== points[i - 1].y);
  }

  private robotLegs(trip: Trip): { points: Point[]; belt: boolean }[] {
    const bill = this.bills.get(trip.bills[0])!;
    const chamber = bill.type.startsWith("S") ? "Senate" : "House";
    // A new item sets out from the world's starting place: the referral desk here, the White House next door.
    const desk = this.layout.sites.get(this.layout.origin ?? `referral_desk:${chamber}`)!;
    const start = trip.origin ?? desk;
    if (!trip.from) return trip.to.style === "hopper" || trip.to.key === start.key ? [] : [{ points: route(start, trip.to), belt: false }];
    const wing = trip.from.wing === "Senate" ? "Senate" : "House";
    const belt = this.layout.conveyors[wing];
    if (trip.from.style === "hopper" && belt) {
      const ride = [
        { x: belt.from.x * TILE, y: belt.from.y * TILE },
        { x: belt.to.x * TILE, y: belt.to.y * TILE },
      ];
      const wingDesk = this.layout.sites.get(`referral_desk:${wing}`)!;
      const rest = trip.to.key === wingDesk.key ? [] : [{ points: route(wingDesk, trip.to), belt: false }];
      return [{ points: ride, belt: true }, ...rest];
    }
    return [{ points: route(trip.from, trip.to), belt: false }];
  }

  private tripTiming(trip: Trip): { delivered: number; total: number } {
    if (trip.actor) {
      const out = this.pathLength(this.pathFromSeat(trip.actor, trip.from ?? trip.to));
      const carry = trip.from ? this.pathLength(route(trip.from, trip.to)) : 0;
      const back = this.pathLength(this.pathFromSeat(trip.actor, trip.to));
      const ms = (length: number) => (length / WALK_SPEED) * 1000;
      return { delivered: ms(out + carry), total: ms(out + carry + back) };
    }
    const total = this.robotLegs(trip).reduce((sum, leg) => sum + (this.pathLength(leg.points) / (leg.belt ? BELT_SPEED : ROBOT_SPEED)) * 1000, 0);
    return { delivered: total, total };
  }

  private tweenAlong(
    target: Phaser.GameObjects.Components.Transform & Phaser.GameObjects.GameObject,
    points: Point[],
    speed: number,
    done: () => void,
    turn?: (dx: number, dy: number) => void,
  ) {
    const steps = points.slice(1).map((point, i) => ({
      x: point.x,
      y: point.y,
      duration: Math.max(1, (this.pathLength([points[i], point]) / speed) * 1000),
      onStart: () => turn?.(point.x - points[i].x, point.y - points[i].y),
    }));
    if (!steps.length) return done();
    this.tweens.chain({ targets: target, tweens: steps, onComplete: done });
  }

  private deliver(trip: Trip) {
    for (const bill of trip.bills) this.moveBill(bill, trip.to.key);
    this.pulse(trip.to.key);
  }

  private runTrip(trip: Trip) {
    if (trip.actor) return this.runWalk(trip);
    const legs = this.robotLegs(trip);
    const bill = this.bills.get(trip.bills[0])!;
    this.moveBill(bill.id, null);
    const paperKey = paperOf(bill);
    const runLeg = (index: number) => {
      if (index >= legs.length) return this.deliver(trip);
      const leg = legs[index];
      const mover = this.add.container(leg.points[0].x, leg.points[0].y).setDepth(DEPTH.mover);
      if (leg.belt) mover.add(this.add.image(0, 0, paperKey));
      // A pale disc under the robot and its paper held high, so a delivery shows up against the grey road.
      else mover.add([this.add.ellipse(0, 2, 22, 9, 0xfff6d0, 0.8), this.add.image(0, 0, "robot").setOrigin(0.5, 0.8), this.add.image(0, -19, paperKey).setScale(1.5)]);
      this.movers.add(mover);
      this.tweenAlong(mover, leg.points, leg.belt ? BELT_SPEED : ROBOT_SPEED, () => {
        this.movers.delete(mover);
        mover.destroy();
        runLeg(index + 1);
      });
    };
    runLeg(0);
  }

  /** A legislator comes out of their chamber, carries their bills to the next place, and walks back in. */
  private runWalk(trip: Trip) {
    const id = trip.actor!;
    this.sendHome(id); // in case an earlier walk of theirs is still finishing
    const member = this.members.get(id)!;
    const first = this.bills.get(trip.bills[0])!;
    const start = this.pathFromSeat(id, trip.from ?? trip.to)[0];
    const sprite = this.add
      .image(start.x, start.y, "members", id)
      .setOrigin(0.5, 1)
      .setDepth(DEPTH.mover)
      .setAlpha(this.matchesMember(member) ? 1 : 0.25)
      .setInteractive({ cursor: "pointer" });
    sprite.setData("target", { type: "member", id } satisfies Target);
    this.memberSprites.set(id, sprite);
    const walker: Walker = {
      halo: this.add.ellipse(sprite.x, sprite.y, 20, 9, 0xfff6d0, 0.7).setDepth(DEPTH.mover - 1),
      tag: this.text(sprite.x, sprite.y, `${member.name.split(" ").slice(-1)[0]}${trip.role && trip.role !== "sponsor" ? `\n${trip.role}` : ""}`, 7)
        .setOrigin(0.5, 0)
        .setStroke(PALETTE.ink, 0)
        .setBackgroundColor("rgba(46, 42, 68, 0.78)")
        .setPadding(3, 1, 3, 1)
        .setDepth(DEPTH.label - 2), // under the buildings' names, which stay put
      paper: this.add.image(sprite.x, sprite.y, paperOf(first)).setDepth(DEPTH.mover + 1).setVisible(false),
      count: trip.bills.length > 1 ? this.text(sprite.x, sprite.y, `×${trip.bills.length}`, 7, PALETTE.yellow).setOrigin(0, 0.5).setVisible(false) : undefined,
    };
    this.walkers.set(id, walker);
    const carrying = (on: boolean) => {
      walker.paper.setVisible(on);
      walker.count?.setVisible(on);
    };
    // Show the figure's back when it walks away from us.
    const turn = (dx: number, dy: number) => {
      const away = Math.abs(dy) > Math.abs(dx) && dy < 0;
      sprite.setFrame(away ? `${id}:b` : id).setFlipX(!away && dx < 0);
    };

    const goHome = () => {
      carrying(false);
      this.tweenAlong(sprite, this.pathFromSeat(id, trip.to).reverse(), WALK_SPEED, () => this.sendHome(id), turn);
    };
    if (!trip.from) {
      // Introducing: carry the bill out and drop it.
      carrying(true);
      this.tweenAlong(sprite, this.pathFromSeat(id, trip.to), WALK_SPEED, () => {
        this.deliver(trip);
        goHome();
      }, turn);
      return;
    }
    const from = trip.from;
    this.tweenAlong(sprite, this.pathFromSeat(id, from), WALK_SPEED, () => {
      for (const bill of trip.bills) this.moveBill(bill, null);
      carrying(true);
      this.tweenAlong(sprite, route(from, trip.to), WALK_SPEED, () => {
        this.deliver(trip);
        goHome();
      }, turn);
    }, turn);
  }

  /** Back inside: the figure leaves the map. */
  private sendHome(id: string) {
    const walker = this.walkers.get(id);
    const sprite = this.memberSprites.get(id);
    if (!walker || !sprite) return;
    this.tweens.killTweensOf(sprite);
    sprite.destroy();
    this.memberSprites.delete(id);
    walker.halo.destroy();
    walker.tag.destroy();
    walker.paper.destroy();
    walker.count?.destroy();
    this.walkers.delete(id);
    if (this.selected?.type === "member" && this.selected.id === id) this.ring.setVisible(false);
  }

  private followWalkers() {
    const big = this.actorScale;
    const zoom = this.cameras.main.zoom;
    const tagScale = 12 / (7 * zoom); // about 12px on screen, on a dark pill
    for (const [id, walker] of this.walkers) {
      const sprite = this.memberSprites.get(id)!;
      sprite.setScale(big);
      walker.halo.setScale(big).setPosition(sprite.x, sprite.y - 1).setAlpha(sprite.alpha * 0.7);
      walker.tag.setPosition(sprite.x, sprite.y + 1).setScale(Math.max(1, tagScale));
      // The bill they carry is drawn larger again than they are: it is what the walk is about.
      walker.paper.setScale(big * 1.5).setPosition(sprite.x, sprite.y - (SPRITE_H + 8) * big);
      walker.count?.setScale(Math.max(1, tagScale)).setPosition(sprite.x + 6 * big, sprite.y - (SPRITE_H + 5) * big);
    }
    for (const mover of this.movers) mover.setScale(big);
    if (this.selected?.type === "member" && this.walkers.has(this.selected.id)) {
      const sprite = this.memberSprites.get(this.selected.id)!;
      this.ring.setPosition(sprite.x, sprite.y - 2);
    }
  }

  private pulse(siteKey: string) {
    const site = this.layout.sites.get(siteKey);
    if (!site) return;
    const anchor = anchorOf(site);
    const flash = this.add.circle(anchor.x, anchor.y, 6, 0xffd84a, 0.8).setDepth(DEPTH.mover);
    this.tweens.add({ targets: flash, scale: 3, alpha: 0, duration: 450, onComplete: () => flash.destroy() });
  }
}

function formatDay(day: string): string {
  const date = new Date(`${day}T12:00:00`);
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

/** The site a place inside belongs to: a chamber's floor, a building that is entered whole, or a committee's room. */
const siteKeyOfPlace = (place: string, own: string[] = []) => (place === "House" || place === "Senate" ? `floor:${place}` : own.includes(place) ? place : `committee:${place}`);

export function startGame(parent: HTMLElement, world: World, hooks: SceneHooks, layout?: (world: World) => Layout): WorldScene {
  const scene = new WorldScene(world, hooks, layout);
  const interior = new InteriorScene(world, {
    pick: (id) => scene.select({ type: "member", id }, false),
    pile: (place) => scene.select({ type: "site", id: siteKeyOfPlace(place, scene.layout.enterable) }, false),
    calendar: (place) => hooks.onCalendar(place),
    office: (place, key) => hooks.onOffice?.(place, key),
    pileInfo: (place) => ({
      count: scene.billsAt(siteKeyOfPlace(place, scene.layout.enterable)).length,
      label: place === "House" || place === "Senate" ? "on the floor" : scene.layout.piles?.[place] ?? "with the committee",
    }),
  });
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    backgroundColor: PALETTE.grass,
    pixelArt: true,
    // A hidden tab reports a zero-size parent, and WebGL cannot start at zero size.
    scale: { mode: Phaser.Scale.RESIZE, width: Math.max(parent.clientWidth, 320), height: Math.max(parent.clientHeight, 240) },
    scene: [scene, interior],
    banner: false,
    disableContextMenu: true,
  });
  // The pane or an iframe can change size without a window resize event.
  const resized = new ResizeObserver(() => {
    const width = parent.clientWidth;
    const height = parent.clientHeight;
    if (width > 0 && height > 0 && (width !== game.scale.width || height !== game.scale.height)) game.scale.resize(width, height);
  });
  resized.observe(parent);
  game.events.once(Phaser.Core.Events.DESTROY, () => resized.disconnect());
  return scene;
}
