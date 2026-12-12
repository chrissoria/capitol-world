// The side panel: everything on the map is also reachable here with a keyboard.

import { loadCongressLine, loadMemberFacts, loadSearch, loadSearchOf, loadText } from "../data/load";
import { comingMeetings, liveMeeting, meetingTime, meetingUrl, pastMeetings, type CommitteeInfo, type CommitteeMeeting } from "../data/meetings";
import type { Bill, Member, SearchIndex, World } from "../data/types";
import { billLabel, ordinal } from "../data/types";
import { ERA } from "../world/era";
import type { Site } from "../world/layout";
import type { Filter, Target } from "../world/scene";
import type { WorldDef } from "../worlds/types";
import { add, el, niceDate, put } from "./dom";
import { describeFinished, explainSite, explainStage, useNotes } from "./explain";
import { contactBox } from "./contact";
import { memberFacts } from "./member";
import { createRoster } from "./roster";
import { createStats } from "./stats";
import { createWhiteboard } from "./whiteboard";

export const SHARED_STAGES: Record<string, string> = {
  hopper: "Just introduced",
  referral_desk: "Referred (committee not identified)",
  committee: "In committee",
  calendar: "On a calendar",
  floor: "On the floor",
  other_chamber: "Sent to the other chamber",
  conference: "Resolving differences",
  president: "Headed to the President",
  law: "Became law",
  vetoed: "Vetoed",
  adopted: "Resolution adopted",
};
export const STAGES: Record<string, string> = { ...SHARED_STAGES };
/** Why a bill is dead. The keys are written by build_world_snapshot.py. */
const SHARED_FATES: Record<string, { name: string; how: string }> = {
  v: { name: "Vetoed", how: "The President returned these without signing them, and Congress did not override the veto." },
  f: { name: "Lost a floor vote", how: "The latest action on each of these is a vote it lost: a passage vote that failed, a motion that was rejected, or a vote to end debate that fell short. A chamber can vote again, so a few come back." },
  s: { name: "No action in a year", how: "Nothing has happened to these for a year or more, so they are presumed dead. In the six Congresses before this one, 96 in 100 such bills never moved again. One that does move leaves this list." },
  c: { name: "Died in committee", how: "These were sent to a committee and were still there when the Congress ended." },
  w: { name: "Died waiting for a floor vote", how: "A committee sent these on, or they were placed on a calendar, but the chamber never voted on them before the Congress ended." },
  o: { name: "Died in the other chamber", how: "One chamber passed these and the other did not before the Congress ended." },
  b: { name: "Passed both chambers, never became law", how: "Both chambers passed some version of these, but they did not agree on one text, or it was not signed, before the Congress ended." },
};
export const FATES: Record<string, { name: string; how: string }> = { ...SHARED_FATES };
const SLUGS: Record<string, string> = {
  hr: "house-bill",
  s: "senate-bill",
  hres: "house-resolution",
  sres: "senate-resolution",
  hjres: "house-joint-resolution",
  sjres: "senate-joint-resolution",
  hconres: "house-concurrent-resolution",
  sconres: "senate-concurrent-resolution",
};

export interface PanelActions {
  select(target: Target | null): void;
  filter(filter: Filter): void;
  billsAt(siteKey: string): Bill[];
  siteOf(billId: string): Site | undefined;
  siteByKey(key: string): Site | undefined;
  committee(code: string): Promise<CommitteeInfo | undefined>;
  /** Show a committee's room as it would have been for one of its meetings. */
  stage(code: string, meetingId: string): void;
  /** Where a member's figure is in the world right now, in a few words. */
  whereIs(memberId: string): string;
  /** Bring a building into view on the map, without selecting it. */
  lookAt(siteKey: string): void;
  /** The whiteboard in the library has been opened or closed. */
  learning(open: boolean): void;
  /** The map as drawn, for the view through the library's window. */
  mapView(): CanvasImageSource | null;
  /** Go to another world. */
  travel(world: string): void;
}

function congressUrl(id: string): string {
  const [congress, type, number] = id.split("-");
  return `https://www.congress.gov/bill/${congress}th-congress/${SLUGS[type] ?? "house-bill"}/${number}`;
}

export function createPanel(world: World, actions: PanelActions, def: WorldDef) {
  const words = def.words;
  for (const key of Object.keys(STAGES)) delete STAGES[key];
  for (const key of Object.keys(FATES)) delete FATES[key];
  Object.assign(STAGES, SHARED_STAGES, words.stages);
  Object.assign(FATES, SHARED_FATES, words.fates ?? {});
  // A finished Congress shows every bill where it ended, so nothing is "active" or "recent".
  const final = Boolean(world.final);
  const congressName = words.period(world);
  // A legislature has committees to enter, a current window of 30 days and bills with sponsors; other worlds may not.
  const leg = def.legislature;
  const capitol = Boolean(leg);
  const period = leg?.period ?? "Congress";
  const periods = leg?.periods ?? "Congresses";
  const officialSite = def.room?.official() ?? leg?.site ?? "Congress.gov";
  const urlOf = (id: string) => leg?.url?.(id) ?? congressUrl(id);
  useNotes(leg?.explain, period);
  const Items = words.items[0].toUpperCase() + words.items.slice(1);
  const plural = (n: number) => (n === 1 ? words.item : words.items);
  const active = final ? "" : "active ";
  describeFinished(final);
  // The whiteboard in the Library of Congress, where the Stats tab's figures are drawn as charts.
  const board = createWhiteboard(document.getElementById("whiteboard")!, (open) => actions.learning(open), () => actions.mapView(), def.board);
  const members = new Map(world.members.map((member) => [member.id, member]));
  const bills = new Map(world.bills.map((bill) => [bill.id, bill]));
  const tabs = [...document.querySelectorAll<HTMLButtonElement>("#tabs button")];
  for (const tab of tabs) {
    if (tab.dataset.tab !== "roster") continue;
    tab.hidden = !def.tabs.roster;
    if (def.tabs.rosterLabel) tab.textContent = def.tabs.rosterLabel;
  }
  const sections = {
    inspect: document.getElementById("tab-inspect")!,
    search: document.getElementById("tab-search")!,
    filters: document.getElementById("tab-filters")!,
    stats: document.getElementById("tab-stats")!,
    roster: document.getElementById("tab-roster")!,
  };

  type TabName = keyof typeof sections;
  let activeTab: TabName = "inspect";
  /** Each tab's scroll position when it was last on show; a hidden tab reports zero. */
  const lastScroll: Partial<Record<TabName, number>> = {};

  function showTab(name: TabName) {
    lastScroll[activeTab] = sections[activeTab].scrollTop;
    activeTab = name;
    for (const tab of tabs) tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
    for (const [key, section] of Object.entries(sections)) section.hidden = key !== name;
    if (name === "stats") {
      // The Stats tab is the Library of Congress: go there and open the whiteboard.
      stats.open();
      if (!board.isOpen) {
        if (!def.room) actions.lookAt("library");
        board.open();
      }
    } else board.close();
    if (name === "roster") roster.open();
  }
  for (const tab of tabs) tab.addEventListener("click", () => showTab(tab.dataset.tab as keyof typeof sections));

  const pin = (party: string) => (party || !def.room ? el("span", { class: `pin ${party}`, title: partyName(party) }) : null);
  const partyName = (party: string) => (party === "R" ? "Republican" : party === "D" ? "Democrat" : party ? "Independent" : "");
  const noArea = words.noArea ?? "Several, or none";
  const memberLine = (member: Member) =>
    !member.state ? member.name : `${member.name} (${member.party ? `${member.party}-` : ""}${member.state}${member.chamber === "House" && member.district ? `-${member.district}` : ""})`;

  function billRow(bill: Bill, sub?: string) {
    const button = el(
      "button",
      { type: "button" },
      el("span", { class: "row-title" }, `${billLabel(bill)} · ${bill.title}`),
      el("span", { class: "row-sub" }, sub ?? `${actions.siteOf(bill.id)?.label ?? STAGES[bill.loc.kind]} · ${niceDate(bill.last_action.date)}`),
    );
    button.addEventListener("click", () => actions.select({ type: "bill", id: bill.id }));
    return el("li", {}, button);
  }

  // ── Where the visitor has been ─────────────────────────────────────────────
  // Every view opened in this tab is remembered, so Back retraces the steps
  // without hunting for things on the map, and takes the map along with it.

  // A view opened from Search, Stats or the Roster is preceded by a note of that tab,
  // so Back returns to the results the visitor was looking through.
  type View =
    | { kind: "overview" }
    | { kind: "stage"; stage: string }
    | { kind: "cause"; cause: string }
    | { kind: "area"; area: string }
    | { kind: "target"; target: Target }
    | { kind: "outside"; id: string }
    | { kind: "tab"; tab: TabName };
  const tabOf = (view: View): TabName => (view.kind === "tab" ? view.tab : "inspect");
  const scrollOf = (view: View) => (tabOf(view) === activeTab ? sections[activeTab].scrollTop : (lastScroll[tabOf(view)] ?? 0));
  const trail: { view: View; scroll: number }[] = [{ view: { kind: "overview" }, scroll: 0 }];
  let retracing = false;

  /** Note a newly opened view. Call it before the tab's contents are replaced, so the old scroll position is kept. */
  function visit(view: View) {
    const top = trail[trail.length - 1];
    if (retracing || JSON.stringify(top.view) === JSON.stringify(view)) return;
    top.scroll = scrollOf(top.view);
    if (view.kind !== "tab" && activeTab !== "inspect" && top.view.kind !== "tab") {
      // Leaving another tab for Inspect: remember where from.
      trail.push({ view: { kind: "tab", tab: activeTab }, scroll: sections[activeTab].scrollTop });
    }
    trail.push({ view, scroll: 0 });
    if (trail.length > 80) trail.shift();
    queueMicrotask(() => (sections.inspect.scrollTop = 0));
  }

  function nameOf(view: View): string {
    let name = "Overview";
    if (view.kind === "tab") name = tabs.find((tab) => tab.dataset.tab === view.tab)?.textContent ?? "Back";
    else if (view.kind === "stage") name = STAGES[view.stage] ?? "Stage";
    else if (view.kind === "cause") name = FATES[view.cause]?.name ?? "Memorial";
    else if (view.kind === "area") name = view.area;
    else if (view.kind === "outside") {
      const [, type, number] = view.id.split("-");
      name = billLabel({ type: type.toUpperCase(), number });
    } else if (view.kind === "target") {
      const { type, id } = view.target;
      if (type === "bill") name = bills.has(id) ? billLabel(bills.get(id)!) : "Bill";
      else if (type === "member") name = members.get(id)?.name.split(" ").slice(-1)[0] ?? "Member";
      else name = actions.siteByKey(id)?.short ?? "Building";
    }
    return name.length > 24 ? `${name.slice(0, 23)}…` : name;
  }

  function open(view: View) {
    if (view.kind === "tab") return;
    if (view.kind === "target") return actions.select(view.target);
    actions.select(null);
    if (view.kind === "stage") showStage(view.stage);
    else if (view.kind === "cause") showCause(view.cause);
    else if (view.kind === "area") showArea(view.area);
    else if (view.kind === "outside") void loadSearch().then((index) => showOutside(view.id, index));
  }

  function goBack() {
    if (trail.length < 2) return;
    trail.pop();
    // Coming back to a tab: show its results again, and put Inspect back to what it held before them.
    let returnTo: { tab: TabName; scroll: number } | undefined;
    const marker = trail[trail.length - 1];
    if (marker.view.kind === "tab" && trail.length > 1) {
      returnTo = { tab: marker.view.tab, scroll: marker.scroll };
      trail.pop();
    }
    const { view, scroll } = trail[trail.length - 1];
    retracing = true;
    try {
      open(view);
    } finally {
      retracing = false;
    }
    if (returnTo) showTab(returnTo.tab);
    // Put the lists back where they were; a committee's calendar arrives a moment after the rest.
    const restore = () => {
      sections.inspect.scrollTop = scroll;
      if (returnTo) sections[returnTo.tab].scrollTop = returnTo.scroll;
    };
    queueMicrotask(restore);
    setTimeout(restore, 350);
  }

  /** A bill with no recent action: it has no place on the map, only a page here. */
  function openOutside(id: string) {
    visit({ kind: "outside", id });
    showTab("inspect");
    history.replaceState(null, "", `#bill=${id}`);
    void loadSearch().then((index) => showOutside(id, index)).catch(showOverview);
  }

  const backButton = () => {
    const nav = el("div", { class: "trail" });
    const previous = trail.length > 1 ? trail[trail.length - 2].view : undefined;
    if (previous) {
      const back = el("button", { type: "button", class: "back" }, `← ${nameOf(previous)}`);
      back.setAttribute("aria-label", `Back to ${nameOf(previous)}`);
      back.addEventListener("click", goBack);
      nav.append(back);
    }
    if (previous?.kind !== "overview") {
      const home = el("button", { type: "button", class: "back" }, "Overview");
      home.addEventListener("click", () => actions.select(null));
      nav.append(home);
    }
    return nav;
  };

  // ── Inspect ────────────────────────────────────────────────────────────────

  function showOverview() {
    const byStage = new Map<string, number>();
    for (const bill of world.bills) byStage.set(bill.loc.kind, (byStage.get(bill.loc.kind) ?? 0) + 1);
    const byArea = new Map<string, number>();
    for (const bill of world.bills) if (bill.policy_area || noArea) byArea.set(bill.policy_area || noArea, (byArea.get(bill.policy_area || noArea) ?? 0) + 1);
    const areaRows = [...byArea.entries()].sort((a, b) => b[1] - a[1]).map(([area, n]) => {
      const button = el("button", { type: "button" }, el("span", { class: "bar-row" }, el("span", { class: "row-title" }, area), el("span", { class: "count" }, String(n))));
      button.addEventListener("click", () => showArea(area));
      return el("li", {}, button);
    });
    const byPlace = capitol || def.overviewBy === "place";
    const rows = byPlace ? Object.keys(capitol ? STAGES : words.stages).filter((kind) => byStage.get(kind)).map((kind) => {
      const button = el("button", { type: "button" }, el("span", { class: "bar-row" }, el("span", { class: "row-title" }, STAGES[kind]), el("span", { class: "count" }, String(byStage.get(kind)))));
      button.addEventListener("click", () => showStage(kind));
      return el("li", {}, button);
    }) : areaRows;
    // A world that is one room has its meetings on the first page: there is no building to click for them.
    const roomCalendar = def.room ? el("div", {}) : null;
    if (def.room && roomCalendar) {
      const code = def.room.code;
      void actions.committee(code).then((info) => {
        if (info && roomCalendar.isConnected) put(roomCalendar, committeeBlock(code, info));
      });
    }
    put(sections.inspect, 
      el("h2", {}, words.overview(world).title),
      el("p", {}, words.overview(world).lead),
      el("p", { class: "note" }, capitol
        ? `Click a paper or a building. The ${leg!.chambers.House}, the ${leg!.chambers.Senate} and every committee open up so you can go inside. Drag to move around; scroll or pinch to zoom.`
        : def.room ? def.room.hint() : "Click a paper or a building. Drag to move around; scroll or pinch to zoom."),
      ...def.doors.filter((door) => door.site.startsWith("gate")).map((door) => {
        // A way out to another map: offered, but quieter than what this map is showing.
        const go = el("button", { type: "button", class: "door away" }, door.label);
        go.addEventListener("click", () => actions.travel(door.to));
        return el("p", {}, go);
      }),
      ERA[world.congress]
        ? el("details", { class: "explain" }, el("summary", {}, "Signs of the times"),
            el("p", { class: "note" }, `A few small objects on the lawns place this ${period} in its years. Point at one on the map to read it.`),
            el("ul", {}, ...ERA[world.congress].map((marker) => el("li", {}, marker.note))))
        : null,
      roomCalendar,
      el("h3", {}, words.overview(world).where),
      el("ul", { class: "list" }, ...rows),
      el("p", { class: "note" }, final || !capitol ? `Pick one to list its ${words.items}.` : `Pick a stage to list its bills. The other ${(world.counts.total - world.counts.world).toLocaleString()} bills of this ${period} are in Search.`),
      // A world listed by place can be listed by subject as well, where its items have one.
      ...(!capitol && byPlace && world.bills.some((bill) => bill.policy_area) ? [el("h3", {}, "What they are about"), el("ul", { class: "list" }, ...areaRows)] : []),
    );
  }

  /** Every item of one area: the orders that mostly direct one department, say. */
  function showArea(area: string) {
    visit({ kind: "area", area });
    const inArea = world.bills.filter((bill) => (bill.policy_area || noArea) === area).sort((a, b) => b.last_action.date.localeCompare(a.last_action.date));
    put(sections.inspect,
      backButton(),
      el("div", { class: "kicker" }, Items),
      el("h2", {}, area),
      el("p", {}, `${inArea.length.toLocaleString()} ${plural(inArea.length)}.`),
      el("ul", { class: "list" }, ...inArea.slice(0, 200).map((bill) => billRow(bill, `${bill.status} · ${niceDate(bill.last_action.date)}`))),
      inArea.length > 200 ? el("p", { class: "note" }, `Showing the 200 most recent of ${inArea.length}.`) : null,
    );
  }

  /** Every bill at one stage, without having to find its building on the map. */
  function showStage(kind: string) {
    const inStage = world.bills.filter((bill) => bill.loc.kind === kind).sort((a, b) => b.last_action.date.localeCompare(a.last_action.date) || a.id.localeCompare(b.id));
    const places = new Map<string, { site: Site; count: number }>();
    for (const bill of inStage) {
      const site = actions.siteOf(bill.id);
      if (!site) continue;
      const entry = places.get(site.key) ?? { site, count: 0 };
      entry.count++;
      places.set(site.key, entry);
    }
    // A stage with one building is that building: show it exactly as a click on the map would.
    if (places.size === 1) return actions.select({ type: "site", id: [...places.keys()][0] });
    visit({ kind: "stage", stage: kind });
    const placeRows = [...places.values()]
      .sort((a, b) => b.count - a.count || a.site.label.localeCompare(b.site.label))
      .map(({ site, count }) => {
        const button = el("button", { type: "button" }, el("span", { class: "bar-row" }, el("span", { class: "row-title" }, site.label), el("span", { class: "count" }, String(count))));
        button.addEventListener("click", () => actions.select({ type: "site", id: site.key }));
        return el("li", {}, button);
      });
    const shown = inStage.slice(0, 200);
    put(sections.inspect,
      backButton(),
      el("div", { class: "kicker" }, "Stage"),
      el("h2", {}, STAGES[kind] ?? kind),
      el("p", {}, `${inStage.length.toLocaleString()} ${active}bill${inStage.length === 1 ? "" : "s"} in ${places.size} places. Pick a place to go there, or a bill to find it on the map.`),
      explainStage([...places.values()].map((place) => place.site).sort((a, b) => a.wing.localeCompare(b.wing))),
      el("h3", {}, "Places"),
      el("ul", { class: "list" }, ...placeRows),
      el("h3", {}, inStage.length > shown.length ? `The ${shown.length} most recent ${def.words.items}` : Items),
      el("ul", { class: "list" }, ...shown.map((bill) => billRow(bill))),
      inStage.length > shown.length ? el("p", { class: "note" }, `Showing ${shown.length} of ${inStage.length.toLocaleString()}. Pick a place above to see all of its bills.`) : null,
    );
  }

  function showBill(bill: Bill) {
    const sponsor = members.get(bill.sponsor);
    const site = actions.siteOf(bill.id);
    const sponsorButton = sponsor ? el("button", { type: "button" }, pin(sponsor.party), memberLine(sponsor)) : null;
    sponsorButton?.addEventListener("click", () => actions.select({ type: "member", id: bill.sponsor }));
    // The map file carries the start of a long text; the rest arrives a moment after the card opens.
    // A scene this item can be seen in: its argument, re-staged where it was heard.
    const staging = def.staging?.(bill) ?? null;
    const stageButton = el("button", { type: "button", class: "door" }, staging ? `${staging.label} →` : "");
    if (staging) stageButton.addEventListener("click", () => actions.stage(staging.place, bill.id));
    const excerpt = world.summary_source === "excerpt";
    const asked = world.summary_source === "court";
    const summary = bill.summary ? el("p", { class: "long-text tall", tabindex: "0" }, bill.summary) : null;
    const summaryNote = el("p", { class: "note" }, asked ? (bill.type === "APP" ? "The first entry on the application’s docket." : "The question as Oyez puts it.") : excerpt ? "The opening of the order’s text." : world.summary_source === "crs" ? "Official summary by the Congressional Research Service, shortened." : leg?.summaryNote ? `${leg.summaryNote}, shortened.` : "Written by an AI model from the bill text. It may describe an earlier version of the bill.");
    if (summary && bill.summary.endsWith("…")) {
      void loadText(bill.id).then((text) => {
        if (!text || !summary.isConnected) return;
        summary.textContent = text;
        const cut = text.endsWith("…");
        if (excerpt) summaryNote.textContent = cut ? "The order’s text from its first section; it runs on past what is shown here." : "The order’s text, after the opening formula.";
        else if (world.summary_source === "crs") summaryNote.textContent = cut ? "Official summary by the Congressional Research Service; it runs on past what is shown here." : "Official summary by the Congressional Research Service.";
        else if (leg?.summaryNote) summaryNote.textContent = cut ? `${leg.summaryNote}; it runs on past what is shown here.` : `${leg.summaryNote}.`;
      });
    }
    put(sections.inspect, 
      backButton(),
      el("div", { class: "kicker" }, billLabel(bill)),
      el("h2", { class: bill.title.length > 220 ? "long-text title" : "", ...(bill.title.length > 220 ? { tabindex: "0" } : {}) }, bill.title),
      el("p", {}, el("span", { class: "chip stage" }, STAGES[bill.loc.kind] ?? bill.loc.kind), site && site.label !== STAGES[bill.loc.kind] ? el("span", { class: "chip" }, site.label) : null, bill.policy_area ? el("span", { class: "chip" }, bill.policy_area) : null),
      site && capitol ? explainSite(site) : null,
      staging ? el("p", {}, stageButton) : null,
      el("h3", {}, words.actionHeading ?? (capitol ? "Latest action" : "Signed")),
      el("p", { class: "long-text", tabindex: "0" }, el("strong", {}, niceDate(bill.last_action.date)), " — ", bill.last_action.text),
      el("h3", {}, words.personHeading?.(bill) ?? words.person),
      sponsorButton ? el("ul", { class: "list" }, el("li", {}, sponsorButton)) : el("p", {}, words.noPerson?.(bill) ?? bill.author ?? "Unknown"),
      capitol ? el("p", { class: "note" }, `${bill.cosponsors} ${leg!.cosponsor}${bill.cosponsors === 1 ? "" : "s"} · introduced ${niceDate(bill.introduced)}`) : null,
      // A case opens with what it asks; the rest of what is known about it follows.
      ...(asked && summary ? [el("h3", {}, bill.type === "APP" ? "What was asked" : "The question"), summary, summaryNote] : []),
      // What else the world knows about this item: for an order, what it revokes and what revoked it.
      ...(def.itemNotes?.(bill, world) ?? []).flatMap((group) => [
        el("h3", {}, group.heading),
        el("ul", { class: "list" }, ...group.rows.slice(0, 80).map((row) => {
          if (!row.target) return el("li", {}, el("div", { class: "plain-row" }, row.text));
          const known = bills.get(row.target);
          const button = el("button", { type: "button" }, el("span", { class: "row-title" }, known ? `${row.text} · ${known.title}` : row.text), known ? null : el("span", { class: "row-sub" }, "under another president"));
          button.addEventListener("click", () => (known ? actions.select({ type: "bill", id: row.target! }) : (location.hash = `#bill=${row.target}`)));
          return el("li", {}, button);
        })),
      ]),
      summary && !asked ? el("h3", {}, excerpt ? "What it says" : "Summary") : null,
      asked ? null : summary,
      summary && !asked ? summaryNote : null,
      el("p", {}, el("a", { href: bill.url || urlOf(bill.id), target: "_blank", rel: "noopener" }, words.readMore?.(bill) ?? (capitol ? `Read it on ${officialSite} ↗` : "Read the whole order ↗"))),
    );
  }

  function showMember(member: Member) {
    const theirs = world.bills.filter((bill) => bill.sponsor === member.id).sort((a, b) => b.last_action.date.localeCompare(a.last_action.date));
    // The website, time in office and birth date are in a file of their own, which arrives a moment after the card opens.
    const more = capitol ? el("div", {}) : null;
    const write = capitol ? el("div", {}) : null; // the box for writing to them, where their office can be reached
    if (more && write) {
      void loadMemberFacts(member.id).then((facts) => {
        if (!facts || !more.isConnected) return;
        put(more, memberFacts(member, facts, world.congress));
        const box = contactBox(member, facts);
        if (box) put(write, box);
      });
    }
    put(sections.inspect, 
      backButton(),
      el("div", { class: "kicker" }, member.role || (leg ? leg.title(member) : member.chamber === "Senate" ? "Senator" : "Representative")),
      el("h2", {}, pin(member.party), member.name),
      capitol
        ? el("p", {}, el("span", { class: "chip" }, partyName(member.party)), el("span", { class: "chip" }, member.chamber === "House" && member.district ? `${member.state}-${member.district}` : member.state))
        : member.party ? el("p", {}, el("span", { class: "chip" }, partyName(member.party))) : null,
      more,
      el("p", {}, words.memberLine
        ? words.memberLine(member)
        : !capitol
        ? member.group && member.group !== "President"
          ? (member.n_total ? `${member.n_total.toLocaleString()} ${plural(member.n_total)} of this presidency mostly direct this person’s department.` : "")
          : `${member.n_total.toLocaleString()} executive ${plural(member.n_total)} signed.`
        : final
          ? `${words.person} of ${member.n_total.toLocaleString()} bill${member.n_total === 1 ? "" : "s"} in the ${congressName}.`
          : `${words.person} of ${member.n_total.toLocaleString()} bill${member.n_total === 1 ? "" : "s"} this ${period}, ${theirs.length} with an action in the last 30 days.`),
      write,
      theirs.length ? el("h3", {}, !capitol ? Items : final ? "Their bills" : "Active bills") : null,
      el("ul", { class: "list" }, ...theirs.slice(0, 200).map((bill) => billRow(bill))),
      theirs.length > 200 ? el("p", { class: "note" }, `Showing the 200 most recent of ${theirs.length}.`) : null,
      theirs.length ? el("p", { class: "note" }, "The buildings holding these bills are outlined on the map.") : null,
      el("p", { class: "note" }, "The character is generated at random and is not a likeness. What it does inside the building is animation, not a record of the member’s day."),
    );
  }

  /** One meeting, folded: open it for the bills taken up, what was decided, and a way to see it in the room. */
  function meetingRow(code: string, meeting: CommitteeMeeting, info: CommitteeInfo, past: boolean) {
    const facts = [meetingTime(meeting), meeting.type];
    if (meeting.sub) facts.push(info.subcommittees[meeting.sub] ?? "Subcommittee");
    if (meeting.n_bills) facts.push(`${meeting.n_bills} ${plural(meeting.n_bills)}`);
    if (meeting.n_witnesses) facts.push(`${meeting.n_witnesses} witness${meeting.n_witnesses === 1 ? "" : "es"}`);
    const listed = meeting.bills ?? [];
    const billRows = listed.map((id) => {
      const [, type, number] = id.split("-");
      const known = bills.get(id);
      const button = el("button", { type: "button" }, el("span", { class: "row-title" }, `${known ? billLabel(known) : billLabel({ type: (type ?? "").toUpperCase(), number })}${known ? ` · ${known.title}` : ""}`), known ? null : el("span", { class: "row-sub" }, "Not on the map: no action in the last 30 days"));
      button.addEventListener("click", () => {
        if (known) actions.select({ type: "bill", id });
        else openOutside(id);
      });
      return el("li", {}, button);
    });
    const stage = past ? el("button", { type: "button" }, "▶ Re-stage it in the room") : null;
    stage?.addEventListener("click", () => actions.stage(code, meeting.id));
    return el(
      "details",
      { class: "explain meeting" },
      el("summary", {}, el("span", { class: "row-title" }, meeting.title || meeting.type), el("span", { class: "row-sub" }, facts.join(" · "))),
      meeting.place ? el("p", { class: "note" }, meeting.place) : null,
      meeting.outcomes?.length ? el("p", {}, el("strong", {}, "What was decided")) : null,
      meeting.outcomes?.length ? el("ul", { class: "outcomes" }, ...meeting.outcomes.map((line) => el("li", {}, line))) : null,
      billRows.length ? el("p", {}, el("strong", {}, past ? `${Items} taken up` : `${Items} on the agenda`)) : null,
      billRows.length ? el("ul", { class: "list" }, ...billRows) : null,
      meeting.n_bills > listed.length ? el("p", { class: "note" }, `…and ${meeting.n_bills - listed.length} more, listed on ${officialSite}.`) : null,
      el("p", {}, stage, " ", el("a", { href: meetingUrl(meeting, info.chamber), target: "_blank", rel: "noopener" }, `Videos and documents on ${officialSite} ↗`)),
    );
  }

  /** A committee's calendar, past meetings and roster. */
  function committeeBlock(code: string, info: CommitteeInfo) {
    const live = liveMeeting(info);
    const coming = comingMeetings(info);
    const past = pastMeetings(info).filter((meeting) => !meeting.brief);
    const order = (side: string) => info.members.filter((seat) => (seat.side === "majority") === (side === "majority")).sort((a, b) => a.rank - b.rank);
    const roster = [...order("majority"), ...order("minority")].map((seat) => {
      const member = members.get(seat.id);
      if (!member) return null;
      const button = el("button", { type: "button" }, pin(member.party), memberLine(member), seat.title ? el("span", { class: "row-sub" }, seat.title) : null);
      button.addEventListener("click", () => actions.select({ type: "member", id: member.id }));
      return el("li", {}, button);
    });
    const shown = past.slice(0, 8);
    const older = past.slice(8);
    // Where meetings are not in the data, the committee's panel is its members.
    if (leg && !leg.meetings) {
      return el("div", {},
        roster.length ? el("details", { class: "explain" }, el("summary", {}, `Members (${info.members.length})`), el("ul", { class: "list" }, ...roster), leg.rosterNote ? el("p", { class: "note" }, leg.rosterNote) : null) : null);
    }
    return el(
      "div",
      {},
      live ? el("p", {}, el("span", { class: "chip stage" }, "In session now"), live.title) : null,
      el("h3", {}, "Calendar: coming up"),
      coming.length ? el("div", {}, ...coming.map((meeting) => meetingRow(code, meeting, info, false))) : el("p", { class: "note" }, def.room ? def.room.noMeetings() : "Nothing is scheduled. Committees usually announce meetings about a week ahead."),
      el("h3", {}, "Calendar: past meetings"),
      past.length ? el("div", {}, ...shown.map((meeting) => meetingRow(code, meeting, info, true))) : el("p", { class: "note" }, "None on record."),
      older.length ? el("details", { class: "explain" }, el("summary", {}, `${older.length} earlier meetings`), ...older.map((meeting) => meetingRow(code, meeting, info, true))) : null,
      el("p", { class: "note" }, def.room ? def.room.meetingsNote(info.n_meetings, past.length) : `${info.n_meetings.toLocaleString()} meetings this ${period}, counting its subcommittees; the latest ${past.length} are here. Re-staging seats every current member and the listed witnesses. Who actually attended is not recorded.`),
      roster.length ? el("details", { class: "explain" }, el("summary", {}, `Members (${info.members.length})`), el("ul", { class: "list" }, ...roster)) : null,
    );
  }

  /** The memorial: every dead bill of the Congress, counted by the way it died. */
  function showMemorial(site: Site) {
    const dead = world.counts.dead;
    const total = Object.values(dead ?? {}).reduce((sum, n) => sum + n, 0);
    const everything = world.counts.total + ((world.counts as { pending?: number }).pending ?? 0);
    const here = actions.billsAt(site.key);
    const causes = Object.keys(FATES)
      .filter((code) => dead?.[code])
      .map((code) => {
        const button = el("button", { type: "button" }, el("span", { class: "bar-row" }, el("span", { class: "row-title" }, FATES[code].name), el("span", { class: "count" }, dead![code].toLocaleString())));
        button.addEventListener("click", () => showCause(code));
        return el("li", {}, button);
      });
    put(sections.inspect,
      backButton(),
      el("div", { class: "kicker" }, words.kicker(site)),
      el("h2", {}, site.label),
      capitol ? explainSite(site) : null,
      dead
        ? el("p", {}, final
            ? `${total.toLocaleString()} of the ${everything.toLocaleString()} ${capitol ? "bills and resolutions" : words.items} of the ${congressName} ${capitol ? "died" : "were later revoked"}.`
            : capitol
              ? `${total.toLocaleString()} of this ${period}’s ${everything.toLocaleString()} bills and resolutions are dead or presumed dead.`
              : `${total.toLocaleString()} of the ${everything.toLocaleString()} ${words.items} of the ${congressName} have been revoked by a later order.`)
        : el("p", { class: "note" }, "The count of dead bills needs a newer copy of the data. It will appear after the next daily update."),
      causes.length ? el("h3", {}, capitol ? "How they died" : "Why they are here") : null,
      el("ul", { class: "list" }, ...causes),
      dead ? el("p", { class: "note" }, !capitol
        ? `Pick it to list the ${words.items}. They are kept here rather than at their departments.`
        : dead.x
        ? "Pick a cause to list its bills."
        : final
        ? `Pick a cause to list its bills. Only bills that were vetoed or voted down lie at the memorial itself; the rest are on the map where they stood when the ${period} ended.`
        : "Pick a cause to list its bills. A bill is presumed dead after a year with no action, and leaves the list if it moves again.") : null,
      here.length ? el("h3", {}, capitol ? "Laid at the memorial" : "Kept here") : null,
      el("ul", { class: "list" }, ...here.slice(0, 200).map((bill) => billRow(bill, `${FATES[bill.fate ?? ""]?.name ?? ""} · ${niceDate(bill.last_action.date)}`))),
    );
  }

  /** The dead bills of one cause, the most recent first. */
  function showCause(code: string) {
    const view = { kind: "cause", cause: code } as const;
    visit(view);
    showTab("inspect");
    const head = [backButton(), el("div", { class: "kicker" }, "Bill Memorial"), el("h2", {}, FATES[code]?.name ?? "Dead bills"), el("p", {}, FATES[code]?.how ?? "")];
    put(sections.inspect, ...head, el("p", { class: "note" }, `Loading every bill of this ${period}…`));
    void loadSearch().then((index) => {
      if (JSON.stringify(trail[trail.length - 1].view) !== JSON.stringify(view)) return; // the visitor has moved on
      const fate = index.fate ?? "";
      const hits: number[] = [];
      const own = `${world.congress}-`; // an index may cover other periods too
      for (let i = 0; i < fate.length; i++) if (fate[i] === code && index.id[i].startsWith(own)) hits.push(i);
      hits.sort((a, b) => index.date[b].localeCompare(index.date[a]) || index.id[a].localeCompare(index.id[b]));
      const rows = hits.slice(0, 200).map((i) => {
        const id = index.id[i];
        const [, type, number] = id.split("-");
        const onMap = bills.has(id);
        const sponsor = index.sponsor_names?.[index.sponsor[i]] ?? "";
        const button = el(
          "button",
          { type: "button" },
          el("span", { class: "row-title" }, `${billLabel({ type: type.toUpperCase(), number })} · ${index.title[i]}`),
          el("span", { class: "row-sub" }, `${sponsor ? `${sponsor} · ` : ""}last action ${niceDate(index.date[i])}`),
        );
        button.addEventListener("click", () => (onMap ? actions.select({ type: "bill", id }) : openOutside(id)));
        return el("li", {}, button);
      });
      put(sections.inspect, ...head,
        el("p", { class: "note" }, hits.length > 200 ? `Showing the 200 most recent of ${hits.length.toLocaleString()}.` : `${hits.length.toLocaleString()} bill${hits.length === 1 ? "" : "s"}.`),
        el("ul", { class: "list" }, ...rows),
      );
    }, () => put(sections.inspect, ...head, el("p", { class: "note" }, "The list could not be loaded.")));
  }

  function showSite(site: Site) {
    if (site.style === "memorial") return showMemorial(site);
    const here = actions.billsAt(site.key);
    const committee = el("div", {});
    if (site.style === "committee") {
      const code = site.key.replace("committee:", "");
      void actions.committee(code).then((info) => {
        if (info && committee.isConnected) put(committee, committeeBlock(code, info));
      });
    }
    const chair = members.get(world.roles?.chairs[site.key.replace("committee:", "")] ?? "");
    const chairButton = chair ? el("button", { type: "button" }, pin(chair.party), `Chair: ${memberLine(chair)}`) : null;
    chairButton?.addEventListener("click", () => actions.select({ type: "member", id: chair!.id }));
    put(sections.inspect, 
      backButton(),
      el("div", { class: "kicker" }, words.kicker(site)),
      el("h2", {}, site.label),
      capitol ? explainSite(site) : null,
      // A door to another world.
      ...def.doors.filter((door) => door.site === site.key).map((door) => {
        const go = el("button", { type: "button", class: "door" }, door.label);
        go.addEventListener("click", () => actions.travel(door.to));
        return el("p", {}, go);
      }),
      chairButton ? el("ul", { class: "list" }, el("li", {}, chairButton)) : null,
      committee,
      site.style === "committee" ? el("h3", {}, def.room ? def.room.here() : "Bills with this committee") : null,
      el("p", {}, here.length
        ? capitol
          ? `${here.length.toLocaleString()} ${active}bill${here.length === 1 ? "" : "s"} ${final ? "ended" : ""} here.`.replace("  ", " ")
          : `${here.length.toLocaleString()} ${plural(here.length)} here.`
        : !capitol ? (site.style === "gate" || site.style === "library" ? "" : `No ${words.items} here.`) : site.style === "court" ? "" : final ? "No bills ended here." : "No bills with an action in the last 30 days are here."),
      el("ul", { class: "list" }, ...here.slice(0, 200).map((bill) => billRow(bill, [members.get(bill.sponsor)?.name ?? (capitol ? "" : bill.status), niceDate(bill.last_action.date)].filter(Boolean).join(" · ")))),
      here.length > 200 ? el("p", { class: "note" }, `Showing the 200 most recent of ${here.length}.`) : null,
    );
  }

  function showOutside(id: string, index: SearchIndex) {
    const at = index.id.indexOf(id);
    if (at < 0) return showOverview();
    const [, type, number] = id.split("-");
    const sponsor = members.get(index.sponsors[index.sponsor[at]] ?? "");
    put(sections.inspect, 
      backButton(),
      el("div", { class: "kicker" }, billLabel({ type: type.toUpperCase(), number })),
      el("h2", {}, index.title[at]),
      el("p", {}, el("span", { class: "chip stage" }, index.statuses[index.status[at]] ?? ""), index.policy_areas[index.policy_area[at]] ? el("span", { class: "chip" }, index.policy_areas[index.policy_area[at]]) : null),
      el("p", {}, `Last action ${niceDate(index.date[at])}. ${final ? "It is not on the map." : "It has not moved in the last 30 days, so it is not on the map."}`),
      sponsor ? el("p", {}, `${words.person}: `, pin(sponsor.party), memberLine(sponsor)) : null,
      el("p", {}, el("a", { href: urlOf(id), target: "_blank", rel: "noopener" }, `Read it on ${officialSite} ↗`)),
    );
  }

  // ── Search ─────────────────────────────────────────────────────────────────

  const searchBox = el("input", { type: "search", id: "search-box", placeholder: words.searchHint, autocomplete: "off" });
  const searchResults = el("div", {});
  const everywhere = el("input", { type: "checkbox", id: "search-everywhere", checked: "" });
  add(
    sections.search,
    el("label", { for: "search-box" }, capitol ? "Search all bills and members" : `Search every ${words.item}`),
    searchBox,
    // A world with one period, a board's whole record, has no others to search.
    def.room ? null : el("label", { class: "check", for: "search-everywhere" }, everywhere, capitol ? ` Bills of every other ${period} too` : ` ${Items} of every other president too`),
    searchResults,
  );
  let searchRun = 0;

  async function runSearch() {
    const run = ++searchRun;
    const query = searchBox.value.trim().toLowerCase();
    if (query.length < 2) return put(searchResults, el("p", { class: "note" }, `Type at least two characters. All ${world.counts.total.toLocaleString()} bills are searchable.`));
    const words = query.split(/\s+/);
    const people = world.members.filter((member) => words.every((word) => `${member.name} ${member.state}`.toLowerCase().includes(word))).slice(0, 8);
    const peopleRows = people.map((member) => {
      const button = el("button", { type: "button" }, el("span", { class: "row-title" }, pin(member.party), memberLine(member)), el("span", { class: "row-sub" }, capitol ? `${member.n_world} active bills` : `${member.n_total.toLocaleString()} ${def.words.items}`));
      button.addEventListener("click", () => actions.select({ type: "member", id: member.id }));
      return el("li", {}, button);
    });
    put(searchResults, peopleRows.length ? el("h3", {}, "Members") : null, el("ul", { class: "list" }, ...peopleRows), el("p", { class: "note" }, "Searching bills…"));

    let index: SearchIndex;
    try {
      index = await loadSearch();
    } catch {
      if (run === searchRun) searchResults.append(el("p", { class: "note" }, "The bill index could not be loaded."));
      return;
    }
    if (run !== searchRun) return;
    const compact = query.replace(/[\s.]/g, "");
    const hits: number[] = [];
    for (let i = 0; i < index.id.length && hits.length < 60; i++) {
      const [, type, number] = index.id[i].split("-");
      if (`${type}${number}` === compact || number === compact || words.every((word) => index.title[i].toLowerCase().includes(word))) hits.push(i);
    }
    const rows = hits.map((i) => {
      const id = index.id[i];
      const [, type, number] = id.split("-");
      const onMap = bills.has(id);
      const known = def.room ? bills.get(id) : undefined; // in a world that is one room every item is known, by its own number
      const button = el(
        "button",
        { type: "button" },
        el("span", { class: "row-title" }, known ? `${billLabel(known)} · ${known.title}` : `${billLabel({ type: type.toUpperCase(), number })} · ${index.title[i]}`),
        el("span", { class: "row-sub" }, `${index.statuses[index.status[i]] ?? ""} · ${niceDate(index.date[i])}${onMap && !def.room ? " · on the map" : ""}`),
      );
      button.addEventListener("click", () => {
        if (onMap) actions.select({ type: "bill", id });
        else if (Number(id.split("-")[0]) !== world.congress) location.hash = `#bill=${id}`; // another period: open it
        else openOutside(id);
      });
      return el("li", {}, button);
    });
    put(searchResults, 
      peopleRows.length ? el("h3", {}, "Members") : null,
      el("ul", { class: "list" }, ...peopleRows),
      el("h3", {}, hits.length === 60 ? `${Items} (first 60)` : `${Items} (${hits.length})`),
      rows.length ? el("ul", { class: "list" }, ...rows) : el("p", { class: "note" }, `No ${def.words.item} matches.`),
    );

    // The other Congresses, newest first. Their indexes load the first time this is used.
    if (!everywhere.checked || def.room) return;
    const others = (await loadCongressLine()).filter((entry) => entry.congress !== world.congress);
    if (run !== searchRun || !others.length) return;
    const waiting = el("p", { class: "note" }, `Searching the other ${periods}…`);
    searchResults.append(waiting);
    const elsewhere: HTMLElement[] = [];
    for (const entry of others) {
      let other: SearchIndex;
      try {
        other = await loadSearchOf(entry.live ? null : entry.congress);
      } catch {
        continue;
      }
      if (run !== searchRun) return;
      let found = 0;
      for (let i = 0; i < other.id.length && found < 12; i++) {
        const id = other.id[i];
        const [, type, number] = id.split("-");
        if (`${type}${number}` !== compact && number !== compact && !words.every((word) => other.title[i].toLowerCase().includes(word))) continue;
        found++;
        const button = el(
          "button",
          { type: "button" },
          el("span", { class: "row-title" }, `${billLabel({ type: type.toUpperCase(), number })} · ${other.title[i]}`),
          el("span", { class: "row-sub" }, `${leg ? leg.periodName(entry) : (other.sponsor_names?.[other.sponsor[i]] ?? "")} · ${other.statuses[other.status[i]] ?? ""} · ${niceDate(other.date[i])}`),
        );
        // A link to a bill of another Congress opens that Congress with the bill selected.
        button.addEventListener("click", () => (location.hash = `#bill=${id}`));
        elsewhere.push(el("li", {}, button));
      }
    }
    waiting.remove();
    add(
      searchResults,
      el("h3", {}, capitol ? `In other ${periods}` : "Under other presidents"),
      elsewhere.length ? el("ul", { class: "list" }, ...elsewhere) : el("p", { class: "note" }, `No ${def.words.item} matches.`),
      elsewhere.length ? el("p", { class: "note" }, capitol ? `Up to 12 from each ${period}. Picking one opens that ${period}.` : "Up to 12 from each president. Picking one opens that presidency.") : null,
    );
  }
  everywhere.addEventListener("change", () => void runSearch());
  searchBox.addEventListener("input", () => void runSearch());
  void runSearch();

  // ── Filters ────────────────────────────────────────────────────────────────

  const select = (id: string, options: [string, string][]) => {
    const node = el("select", { id });
    for (const [value, label] of options) node.append(el("option", { value }, label));
    return node;
  };
  const areas = [...new Set(world.bills.map((bill) => bill.policy_area).filter(Boolean))].sort();
  const kinds = Object.keys(STAGES).filter((kind) => world.bills.some((bill) => bill.loc.kind === kind));
  const party = select("f-party", [["", "Any party"], ["D", "Democrats"], ["R", "Republicans"], ["I", "Independents"]]);
  const area = select("f-area", [["", "Any policy area"], ...areas.map((a) => [a, a] as [string, string])]);
  const stage = select("f-stage", [["", "Any stage"], ...kinds.map((k) => [k, STAGES[k]] as [string, string])]);
  const deadOnly = el("input", { type: "checkbox", id: "f-dead" });
  const summary = el("p", { class: "note" });
  const reset = el("button", { type: "button" }, "Clear filters");
  const applyFilters = () => {
    const filter: Filter = { party: party.value, policyArea: area.value, stage: stage.value, dead: deadOnly.checked };
    actions.filter(filter);
    const n = world.bills.filter(
      (bill) => (!filter.policyArea || bill.policy_area === filter.policyArea) && (!filter.stage || bill.loc.kind === filter.stage) && (!filter.dead || Boolean(bill.fate)) && (!filter.party || members.get(bill.sponsor)?.party === filter.party),
    ).length;
    summary.textContent = filter.party || filter.policyArea || filter.stage || filter.dead ? `${n.toLocaleString()} of ${world.bills.length.toLocaleString()} ${capitol ? "active bills" : words.items} match. Everything else is dimmed.` : "Nothing is filtered.";
  };
  for (const node of [party, area, stage, deadOnly]) node.addEventListener("change", applyFilters);
  reset.addEventListener("click", () => {
    party.value = area.value = stage.value = "";
    deadOnly.checked = false;
    applyFilters();
  });
  sections.filters.append(
    // A world whose people have no party, or whose items never die, is not offered those filters.
    ...(world.members.some((member) => member.party) ? [el("label", { for: "f-party" }, capitol ? "Sponsor's party" : "Party"), party] : []),
    ...(areas.length ? [el("label", { for: "f-area" }, capitol ? "Policy area" : "Subject"), area] : []),
    el("label", { for: "f-stage" }, capitol ? "Stage" : "Place"), stage,
    ...(words.deadOnly ? [el("label", { class: "check", for: "f-dead" }, deadOnly, ` ${words.deadOnly}`)] : []),
    summary, reset,
  );
  summary.textContent = "Nothing is filtered.";

  const stats = createStats(sections.stats, world, (id) => actions.select({ type: "member", id }), board, def.stats, def.statsNames, def.place?.() ?? null);

  const roster = createRoster(sections.roster, world, actions.whereIs, (id) => actions.select({ type: "member", id }), capitol ? undefined : { title: def.tabs.rosterLabel ?? "People", items: def.tabs.rosterItems ?? words.items, note: def.tabs.rosterNote }, leg?.chambers, def.tabs.seatWord);

  // ── About ──────────────────────────────────────────────────────────────────
  // Out of the way: a small link under the title opens it.

  const about = document.getElementById("about") as HTMLDialogElement;
  const aboutOpen = document.getElementById("about-open")!;
  aboutOpen.hidden = false;
  aboutOpen.addEventListener("click", () => about.showModal());
  about.addEventListener("click", (event) => {
    if (event.target === about) about.close(); // a click on the backdrop
  });
  const ownAbout = leg?.about?.(world, final) ?? def.about?.(world);
  if (ownAbout) {
    add(document.getElementById("about-body")!,
      el("h2", { id: "about-title" }, "About this map"),
      ...ownAbout.flatMap((part) => [part.heading ? el("h3", {}, part.heading) : null, el("p", part.note ? { class: "note" } : {}, part.text)]),
      leg ? el("p", {}, "Party is shown by the pin on each figure and in this panel: ", pin("D"), "Democrat, ", pin("R"), "Republican, ", pin("I"), "Independent.") : null,
    );
  } else add(document.getElementById("about-body")!, 
    el("h2", { id: "about-title" }, "About this map"),
    el("p", {}, "Capitol World shows where the bills of the ", ordinal(world.congress), final ? " U.S. Congress ended up in the legislative process." : " U.S. Congress are in the legislative process. Bills start in a hopper at the bottom and move up: to a committee, onto a calendar, to the floor, across to the other chamber, and on to the White House."),
    el("h3", {}, "The data"),
    final
      ? el("p", {}, "This Congress has ended, so its record is final. It was built once from the Bill Status bulk data that the Government Publishing Office publishes on GovInfo. The current Congress is refreshed each morning from the Congress.gov API.")
      : el("p", {}, "Everything comes from the Congress.gov API through the public dataset ", el("a", { href: "https://huggingface.co/datasets/chrissoria/federal-bills-active", target: "_blank", rel: "noopener" }, "chrissoria/federal-bills-active"), ", refreshed each morning."),
    final
      ? el("p", {}, `Last action ${niceDate(world.data_through)}. All ${world.counts.total.toLocaleString()} bills and resolutions are on the map and searchable. Summaries are the official ones from the Congressional Research Service.`)
      : el("p", {}, `Data through ${niceDate(world.data_through)}. The map shows the ${world.counts.world.toLocaleString()} bills with an action in the last 30 days; all ${world.counts.total.toLocaleString()} are searchable.`),
    world.counts.guessed_locations ? el("p", { class: "note" }, `${world.counts.guessed_locations.toLocaleString()} bills are placed from their last action alone, because their full history has not been collected yet.`) : null,
    el("h3", {}, "How to read it"),
    el("p", {}, "Teal roofs are the House side and purple roofs the Senate side. Paper with a teal band started in the House; a purple band, the Senate. A number over a legislator's head is how many active bills they sponsor."),
    el("p", {}, "Party is shown by the pin on each figure and in this panel: ", pin("D"), "Democrat, ", pin("R"), "Republican, ", pin("I"), "Independent."),
    el("p", {}, "The figures are generated at random from each member's ID. They are not likenesses."),
    el("p", {}, "Click the House or the Senate to step inside. The floor plan is invented, and what the figures do there (eating, reading, talking, presiding) is ambient animation, not a record of anyone’s day. Only the bills, their locations and who carried them come from the data."),
    el("p", {}, "Every committee opens too. Its panel lists the meetings it has scheduled and held, with the bills taken up and any recorded decisions, from the public dataset ", el("a", { href: "https://huggingface.co/datasets/chrissoria/federal-committees", target: "_blank", rel: "noopener" }, "chrissoria/federal-committees"), ". The room fills when a meeting is under way, and any past meeting can be re-staged. The rooms come from six invented designs, a meeting is assumed to last two and a half hours because no end time is published, and every current member is seated because attendance is not recorded."),
    el("p", {}, "Bill summaries are written by an AI model and may describe an earlier version of a bill. Where a bill sits says nothing about its merit."),
    el("h3", {}, "Music"),
    el("p", {}, "The music is made in your browser in the style of an old game console: “Yankee Doodle” on the map and “America the Beautiful” inside the buildings, both long in the public domain. The ♪ button turns it off, and the choice is remembered."),
    el("p", { class: "note" }, "Made by Chris Soria. Not affiliated with Congress."),
  );

  // ── Public ─────────────────────────────────────────────────────────────────

  showOverview();
  return {
    /** Open the Stats tab and the whiteboard: the way in from the statistics office of a room. */
    openStats() {
      showTab("stats");
    },
    show(target: Target | null) {
      // The library has no bills: clicking it opens the Stats tab and the whiteboard.
      if (target?.type === "site" && actions.siteByKey(target.id)?.style === "library") return showTab("stats");
      if (target?.type === "bill" && !bills.has(target.id)) return openOutside(target.id);
      visit(target ? { kind: "target", target } : { kind: "overview" });
      if (!target) showOverview();
      else if (target.type === "bill") showBill(bills.get(target.id)!);
      else if (target.type === "member") {
        const member = members.get(target.id);
        if (member) showMember(member);
      } else {
        const site = actions.siteByKey(target.id);
        if (site) showSite(site);
      }
      if (target) showTab("inspect");
    },
    refresh(target: Target | null) {
      // Called when bills move during the replay, so open lists stay current.
      if (target?.type === "site") {
        const site = actions.siteByKey(target.id);
        if (site && !sections.inspect.hidden) showSite(site);
      }
    },
  };
}
