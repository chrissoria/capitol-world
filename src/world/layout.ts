// The map, in tiles. The White House stands across the top, between the way to
// the map of the country and the Supreme Court; everything below is Congress.
// The heart of it is compact, so a visit can open on all of it at once: the
// two chambers either side of the mall, each with its inbox and calendar, and
// the conference, the law archive and the resolutions hall on the mall itself.
// The committees stand in their own districts below a road, the hoppers below
// them, and the library and the memorial out at the sides. Bills travel from
// the hoppers at the bottom toward the top.

import type { Chamber, Committee } from "../data/types";

export const TILE = 16;
export const MAP_W = 176;
export const MAP_H = 118;
export const AVENUE_HOUSE = 80; // two tiles wide: 80 and 81
export const AVENUE_SENATE = 94; // 94 and 95
export const AVENUE_TOP = 18; // the street in front of the White House
export const AVENUE_BOTTOM = 113;
const CROSSINGS = [AVENUE_TOP, 45, 112];
/** The first row of committees: below the road under the calendars, out of the opening view. */
const DISTRICT_TOP = 74;
const HOPPER_Y = 106;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type SiteStyle =
  | "committee"
  | "chamber"
  | "calendar"
  | "inbox"
  | "desk"
  | "hopper"
  | "conference"
  | "whitehouse"
  | "archive"
  | "hall"
  | "memorial"
  | "library"
  | "department"
  | "gate"
  | "construction"
  | "court"
  | "atlas"
  | "mansion";

export interface Site {
  key: string;
  style: SiteStyle;
  label: string;
  short: string;
  wing: "House" | "Senate" | "Center";
  rect: Rect;
  /** Row of tiles in front of the building where bills are stacked. */
  dock: { x: number; y: number; w: number };
  /** Street in front of the dock that robots drive along. */
  lane: number;
  capacity: number;
  /** For a gate: the world (or the map of the United States) a click on it leads to. */
  travel?: string;
  /** A shared building out in one wing: the only avenue its street runs to. */
  reach?: "House" | "Senate";
}

/** What a legislature's map has that Congress's does not, or calls by another name. */
export interface Plan {
  /** What the two houses are called, by the wing each fills. */
  chambers: { House: string; Senate: string };
  /** The buildings across the top, in place of the White House, the Supreme Court and the way to the map of the country. */
  top: Site[];
  /** Other names for the buildings the houses share, as [label, short]. */
  shared?: Partial<Record<"adopted" | "law" | "library" | "memorial" | "conference", [string, string]>>;
  /** What each house calls the list of bills waiting for its floor: "Calendar" in Congress. */
  calendar?: string;
  /** What a two-year period is called: "Congress" in Washington, "session" in Sacramento. */
  period?: string;
  /** The fates whose bills are laid at the memorial, where they are more than a veto and a lost vote. */
  graveyard?: Layout["graveyard"];
}

export interface Layout {
  /** What the two houses are called, where it is not "House" and "Senate". */
  names?: { House: string; Senate: string };
  /** What a two-year period is called, where it is not "Congress". */
  period?: string;
  sites: Map<string, Site>;
  chambers: Partial<Record<"House" | "Senate", Rect>>;
  conveyors: Partial<Record<"House" | "Senate", { from: { x: number; y: number }; to: { x: number; y: number } }>>;
  pool?: Rect;
  /** Where a new item starts its first journey from, when it is not a hopper: a site key. */
  origin?: string;
  /** Items with one of these fates are laid at this site instead of where they stood. */
  graveyard?: { fates: string[]; site: string };
  /** Set where the world is one room, a board's or a council's own chamber: the room's code. There is no map to leave it for. */
  council?: string;
  /** Whose flags stand in that room: the state's postal code and the place's Census code. */
  flags?: { state?: string; place?: string };
  /** Buildings, other than the Capitol's chambers and committees, that can be gone inside: site keys. */
  enterable?: string[];
  /** What to say of a scene staged inside such a building for one item; null if there is none to stage. */
  staged?(itemId: string): string | null;
  /** What the pile of papers inside such a building is, by site key: "on the Resolute desk". */
  piles?: Record<string, string>;
  /** The site for a location key, when the world does not use the Capitol's rules. */
  siteOf?(loc: string | null): string | null;
  lanes: { y: number; x1: number; x2: number }[];
  avenues: { x: number; y1: number; y2: number }[];
}

const mirror = (rect: Rect): Rect => ({ ...rect, x: MAP_W - rect.x - rect.w });

export function makeSite(
  key: string,
  style: SiteStyle,
  label: string,
  short: string,
  wing: Site["wing"],
  rect: Rect,
  dock?: { x: number; w: number },
): Site {
  const dockRow = { x: dock?.x ?? rect.x, y: rect.y + rect.h, w: dock?.w ?? rect.w };
  return {
    key,
    style,
    label,
    short,
    wing,
    rect,
    dock: dockRow,
    lane: rect.y + rect.h + 1,
    capacity: Math.max(1, Math.floor((dockRow.w * TILE - 20) / 12)),
  };
}

function shortName(name: string): string {
  return name
    .replace(/ Committee$/, "")
    .replace(/^Committee on /, "")
    .replace(/, and /g, " & ")
    .replace(/ and /g, " & ");
}

/** The sites a visit opens on: the heart of the map, which the camera frames whole. */
export const CORE_STYLES: SiteStyle[] = ["whitehouse", "mansion", "court", "atlas", "chamber", "inbox", "calendar", "conference", "archive", "hall"];

/** The executive's place at the head of the avenues, where Congress's map has the White House. */
export const EXECUTIVE_RECT: Rect = { x: 72, y: 3, w: 32, h: 14 };

/** The way out to the map of the United States: a board on the lawn to the west of the executive. */
export function atlasGate(): Site {
  const atlas = makeSite("gate-usa", "atlas", "Map of the United States", "U.S. Map", "Center", { x: 47, y: 6, w: 22, h: 11 }, { x: 52, w: 12 });
  atlas.travel = "usa";
  return atlas;
}

export function buildLayout(committees: Committee[], plan?: Plan): Layout {
  const sites = new Map<string, Site>();
  const add = (entry: Site) => sites.set(entry.key, entry);
  const names = plan?.chambers ?? { House: "House", Senate: "Senate" };
  const shared = (key: keyof NonNullable<Plan["shared"]>, label: string, short: string) => plan?.shared?.[key] ?? [label, short];

  if (plan) for (const entry of plan.top) add(entry);
  else {
    // The other two branches, across the top.
    add(makeSite("president", "whitehouse", "White House", "White House", "Center", EXECUTIVE_RECT, { x: 80, w: 16 }));
    add(makeSite("court", "court", "Supreme Court", "Supreme Court", "Center", { x: 107, y: 6, w: 22, h: 11 }, { x: 112, w: 12 }));
    // The way out to the map of the United States, on the lawn the other side of the White House from the court.
    add(atlasGate());
  }

  // Where a bill ends, on the mall under the conference: made law, or adopted as a resolution.
  add(makeSite("law", "archive", ...shared("law", "Law Archive", "Law Archive"), "Center", { x: 83, y: 31, w: 10, h: 5 }));
  add(makeSite("adopted", "hall", ...shared("adopted", "Resolutions Hall", "Resolutions"), "Center", { x: 83, y: 39, w: 10, h: 5 }));
  // Out at the sides, beside the chambers: the library and the memorial, for the visitor who goes looking.
  const beside: Rect = { x: 22, y: 36, w: 16, h: 8 };
  add({ ...makeSite("library", "library", ...shared("library", "Library of Congress", "Library"), "Center", beside), reach: "House" });
  add({ ...makeSite("memorial", "memorial", ...shared("memorial", "Bill Memorial", "Bill Memorial"), "Center", mirror(beside)), reach: "Senate" });
  add(makeSite("conference", "conference", ...shared("conference", "Conference Room", "Conference"), "Center", { x: 83, y: 20, w: 10, h: 8 }));

  const houseChamber: Rect = { x: 42, y: 21, w: 30, h: 23 };
  const wings: { chamber: "House" | "Senate"; flip: (r: Rect) => Rect }[] = [
    { chamber: "House", flip: (r) => r },
    { chamber: "Senate", flip: mirror },
  ];
  const chambers = { House: houseChamber, Senate: mirror(houseChamber) };
  const conveyors = {} as Layout["conveyors"];

  for (const { chamber, flip } of wings) {
    const floorDock = flip({ x: 45, y: 0, w: 24, h: 0 });
    const name = names[chamber];
    const calendar = plan?.calendar ?? "Calendar";
    add(makeSite(`floor:${chamber}`, "chamber", `${name} Floor`, `${name} Floor`, chamber, chambers[chamber], {
      x: floorDock.x,
      w: floorDock.w,
    }));
    add(makeSite(`other_chamber:${chamber}`, "inbox", `${name} Inbox`, "Inbox", chamber, flip({ x: 73, y: 26, w: 6, h: 4 })));
    add(makeSite(`calendar:${chamber}`, "calendar", `${name} ${calendar}`, calendar, chamber, flip({ x: 45, y: 48, w: 24, h: 6 })));
    add(makeSite(`referral_desk:${chamber}`, "desk", `${name} Referral Desk`, "Referral Desk", chamber, flip({ x: 34, y: HOPPER_Y, w: 12, h: 5 })));
    const hopper = flip({ x: 6, y: HOPPER_Y, w: 9, h: 5 });
    add(makeSite(`hopper:${chamber}`, "hopper", `${name} Hopper`, "Hopper", chamber, hopper));
    const desk = sites.get(`referral_desk:${chamber}`)!.rect;
    const beltY = hopper.y + 2.5;
    conveyors[chamber] =
      chamber === "House"
        ? { from: { x: hopper.x + hopper.w, y: beltY }, to: { x: desk.x, y: beltY } }
        : { from: { x: hopper.x, y: beltY }, to: { x: desk.x + desk.w, y: beltY } };

    const own = committees
      .filter((c) => c.chamber === chamber)
      .sort((a, b) => a.name.localeCompare(b.name));
    // A state house can have half as many committees again as a house of Congress: they are set closer.
    const close = Boolean(plan) && own.length > 24;
    const across = close ? 8 : 6;
    own.forEach((committee, index) => {
      const col = index % across;
      const row = Math.floor(index / across);
      const rect = flip(close ? { x: 5 + 9 * col, y: DISTRICT_TOP + 7 * row, w: 8, h: 5 } : { x: 5 + 12 * col, y: DISTRICT_TOP + 8 * row, w: 10, h: 5 });
      add(makeSite(`committee:${committee.code}`, "committee", committee.name, shortName(committee.name), chamber, rect));
    });
  }

  const joint = committees.filter((c) => c.chamber !== "House" && c.chamber !== "Senate" && c.n_bills > 0);
  joint.forEach((committee, index) => {
    add(makeSite(`committee:${committee.code}`, "committee", committee.name, shortName(committee.name), "Center", {
      x: 83,
      y: DISTRICT_TOP + 8 * index,
      w: 10,
      h: 5,
    }));
  });

  return { ...(plan ? { names, period: plan.period, graveyard: plan.graveyard } : {}), sites, chambers, conveyors, pool: { x: 85, y: 48, w: 6, h: 14 }, ...streets(sites) };
}

/** Streets for a set of sites: a lane from each dock to its avenue (centre sites reach both), and the two avenues. */
export function streets(sites: Map<string, Site>): Pick<Layout, "lanes" | "avenues"> {
  const lanes: Layout["lanes"] = [];
  for (const entry of sites.values()) {
    const centre = entry.dock.x + entry.dock.w / 2;
    const side = entry.reach ?? entry.wing;
    if (side === "House") lanes.push({ y: entry.lane, x1: Math.min(centre, entry.dock.x), x2: AVENUE_HOUSE + 2 });
    else if (side === "Senate") lanes.push({ y: entry.lane, x1: AVENUE_SENATE, x2: Math.max(centre, entry.dock.x + entry.dock.w) });
    else lanes.push({ y: entry.lane, x1: Math.min(entry.dock.x, AVENUE_HOUSE), x2: Math.max(entry.dock.x + entry.dock.w, AVENUE_SENATE + 2) });
  }
  for (const y of CROSSINGS) lanes.push({ y, x1: AVENUE_HOUSE, x2: AVENUE_SENATE + 2 });
  return {
    lanes,
    avenues: [
      { x: AVENUE_HOUSE, y1: AVENUE_TOP, y2: AVENUE_BOTTOM },
      { x: AVENUE_SENATE, y1: AVENUE_TOP, y2: AVENUE_BOTTOM },
    ],
  };
}

/** Which site a location key ("committee:House:hsif00", "calendar:Senate", "law") belongs to. */
export function siteKeyFor(loc: string | null, sites: Map<string, Site>, fallbackChamber: Chamber = "House"): string | null {
  if (!loc) return null;
  const parts = loc.split(":");
  const kind = parts[0];
  const chamber = parts.find((part) => part === "House" || part === "Senate") ?? (fallbackChamber || "House");
  if (kind === "committee") {
    const code = parts[parts.length - 1];
    if (sites.has(`committee:${code}`)) return `committee:${code}`;
    return `referral_desk:${chamber}`;
  }
  if (kind === "vetoed") return "memorial"; // a vetoed bill is laid at the memorial
  if (["president", "law", "adopted", "conference"].includes(kind)) return kind;
  const key = `${kind}:${chamber}`;
  return sites.has(key) ? key : `referral_desk:${chamber}`;
}

export function anchorOf(entry: Site): { x: number; y: number } {
  return { x: (entry.dock.x + entry.dock.w / 2) * TILE, y: (entry.dock.y + 0.5) * TILE };
}

/** Street route between two sites, in pixels. */
export function route(from: Site, to: Site): { x: number; y: number }[] {
  const avenue = (entry: Site, other: Site) => {
    const wing = entry.reach ?? (entry.wing === "Center" ? (other.reach ?? (other.wing === "Senate" ? "Senate" : "House")) : entry.wing);
    return (wing === "House" ? AVENUE_HOUSE + 1 : AVENUE_SENATE + 1) * TILE;
  };
  const a = anchorOf(from);
  const b = anchorOf(to);
  const laneA = (from.lane + 0.5) * TILE;
  const laneB = (to.lane + 0.5) * TILE;
  const aveA = avenue(from, to);
  const aveB = avenue(to, from);
  const points = [a, { x: a.x, y: laneA }, { x: aveA, y: laneA }];
  if (aveA !== aveB) {
    const crossing = CROSSINGS.map((y) => (y + 0.5) * TILE).sort(
      (p, q) => Math.abs(p - laneA) + Math.abs(p - laneB) - (Math.abs(q - laneA) + Math.abs(q - laneB)),
    )[0];
    points.push({ x: aveA, y: crossing }, { x: aveB, y: crossing });
  }
  points.push({ x: aveB, y: laneB }, { x: b.x, y: laneB }, b);
  return points.filter((point, index) => index === 0 || point.x !== points[index - 1].x || point.y !== points[index - 1].y);
}
