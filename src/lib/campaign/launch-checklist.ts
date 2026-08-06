/**
 * The launch checklist, as data.
 *
 * It used to be a markdown string you downloaded. That was value leaving the
 * product at the moment it became useful: a file cannot show progress, cannot
 * answer a question, and gives nobody a reason to come back. Structured items
 * can be ticked, filtered, and — the part clients actually care about —
 * answered.
 *
 * Every item carries the question a client asks when they see it. That is the
 * difference between a checklist and a consultant.
 */

import type { Verdict } from "./budget-planner";

export type ChecklistGroup =
  | "Before we spend"
  | "The campaign"
  | "The ads"
  | "Traffic we bought"
  | "Measurement and tracking"
  | "After it runs";

export type ChecklistItem = {
  id: string;
  group: ChecklistGroup;
  /** What to do, in the user's words. */
  task: string;
  /** The question a client asks when they see this item. */
  clientQuestion: string;
  /** The answer, in plain terms. This is the product. */
  answer: string;
  /** True when nothing can safely go live until this is done. */
  blocking: boolean;
  /** Set when Qwick already knows the answer from measured evidence. */
  status?: "done" | "blocked";
  statusNote?: string;
};

export const GROUP_ORDER: ChecklistGroup[] = [
  "Before we spend",
  "The campaign",
  "The ads",
  "Traffic we bought",
  "Measurement and tracking",
  "After it runs",
];

export function buildChecklist(ctx: {
  verdict: Verdict;
  currency: string;
  budgetLabel: string;
  bidLabel: string;
  adGroupCount: number;
  hasConversionEvent: boolean;
  mentionRate: number | null;
  probeCount: number;
}): ChecklistItem[] {
  const objective =
    ctx.verdict.objective === "impressions"
      ? "Reach"
      : ctx.verdict.objective === "clicks"
        ? "Clicks"
        : "Conversions";

  const items: ChecklistItem[] = [
    {
      id: "billing",
      group: "Before we spend",
      task: "Confirm billing is current and you know your threshold",
      clientQuestion: "Will this charge me unexpectedly?",
      answer:
        "No. Nothing spends until you unpause it yourself. Ads Manager bills you postpaid — when you hit a threshold or at the end of the cycle, whichever comes first — so check Billing → Overview to see where that threshold sits before you go live.",
      blocking: true,
    },
    {
      id: "paused",
      group: "Before we spend",
      task: "Confirm every object is still paused after upload",
      clientQuestion: "What happens the second I upload the file?",
      answer:
        "Nothing serves. Everything Qwick compiles defaults to paused, and uploading a file is not the same as activating it. You choose the moment spend starts.",
      blocking: true,
    },
    {
      id: "objective",
      group: "The campaign",
      task: `Set the objective to ${objective}`,
      clientQuestion: "Why this objective and not another?",
      answer: ctx.verdict.reasoning.join(" ") || "See the recommendation basis above.",
      blocking: true,
    },
    {
      id: "budget",
      group: "The campaign",
      task: `Set the lifetime budget to ${ctx.budgetLabel}`,
      clientQuestion: "What does this budget actually buy me?",
      answer: `Up to ${ctx.verdict.bid.estimatedUnits} ${ctx.verdict.bid.unit} at a ${ctx.bidLabel} bid. That is a ceiling, not a forecast — it assumes you win every auction at exactly that price. Real delivery is lower, and if the bid sits below the clearing price it can be zero.`,
      blocking: true,
    },
    {
      id: "geo",
      group: "The campaign",
      task: "Set locations and the start and end dates",
      clientQuestion: "Where will these ads show?",
      answer:
        "Only where you set. Leave locations empty and the campaign can target everywhere available, which spends your budget on places you do not ship to.",
      blocking: true,
    },
    {
      id: "adgroups",
      group: "The campaign",
      task: `Upload the ${ctx.adGroupCount} ad groups and confirm every row imported`,
      clientQuestion: "How do you decide what an ad group is?",
      answer:
        "One ad group, one shopper job, taken from a real customer question we measured rather than a product category. Mixing jobs in one ad group means delivery cannot learn which one works, and neither can you.",
      blocking: true,
    },
    {
      id: "adcopy",
      group: "The ads",
      task: "Write one ad per ad group: title, description, link, image",
      clientQuestion: "Who writes the ads?",
      answer:
        "You or your agency, today. Qwick drafts copy in the simulator, but the ad-group file the platform accepts carries no ad fields at all — titles, bodies, links and images are entered in Ads Manager by hand. Anyone who tells you one CSV creates the whole campaign has not tried it.",
      blocking: true,
    },
    {
      id: "claims",
      group: "The ads",
      task: "Check every price, award and claim appears on your own site",
      clientQuestion: "What stops us claiming something we cannot back up?",
      answer:
        "This check. An award or a discount that is not evidenced on your site is the fastest route to a rejected ad, and the slowest to fix. Titles are 3–50 characters and descriptions cap at 100, and the form warns copy may still be truncated in some placements.",
      blocking: true,
    },
    {
      id: "landing",
      group: "Traffic we bought",
      task: "Confirm each link resolves and matches the promise in its ad",
      clientQuestion: "What happens to the people who click?",
      answer:
        "They land where the ad promised, or you have paid for a bounce. The card, the landing page hero, the price and the call to action all have to say the same thing — a mismatch here wastes every click you bought upstream.",
      blocking: true,
    },
    {
      id: "utm",
      group: "Traffic we bought",
      task: "Agree the query-parameter scheme so clicks are attributable",
      clientQuestion: "How will I know this traffic came from you?",
      answer:
        "Through the parameters appended to every destination URL. Supported template values are {campaign_id}, {ad_group_id}, {ad_id}, {ad_account_id} and {oppref} — anything else is ignored, and without them this traffic is indistinguishable from direct in your analytics.",
      blocking: true,
    },
    {
      id: "datasource",
      group: "Measurement and tracking",
      task: "Create a conversion data source in Ads Manager → Tools → Conversions",
      clientQuestion: "Why can we not optimise for sales yet?",
      answer:
        "Because there is nothing to optimise toward. A conversion campaign needs exactly one active standard conversion event, and an event needs a data source. Until that exists the platform will not let a conversion campaign run, whatever anyone promises.",
      blocking: !ctx.hasConversionEvent,
      status: ctx.hasConversionEvent ? "done" : "blocked",
      statusNote: ctx.hasConversionEvent
        ? "You confirmed an event is active and firing."
        : "No active event. Conversions objective is unavailable until this is done.",
    },
    {
      id: "eventfires",
      group: "Measurement and tracking",
      task: "Fire the event on a real order and confirm it arrives",
      clientQuestion: "How do I know tracking actually works?",
      answer:
        "Place one real order and watch the event land. An event that exists in the dashboard but never fires produces a campaign that looks like it failed when it was only ever blind.",
      blocking: true,
    },
    {
      id: "dedup",
      group: "Measurement and tracking",
      task: "If browser and server events both fire, confirm they deduplicate",
      clientQuestion: "Could we be double-counting sales?",
      answer:
        "Yes, if both a browser pixel and a server event report the same order without a shared identifier. Two counts of one sale halves your apparent cost per acquisition and makes a losing campaign look profitable.",
      blocking: false,
    },
    {
      id: "reconcile",
      group: "After it runs",
      task: "Export cumulative values, daily values and export-for-edit, then import them",
      clientQuestion: "How do I know what you changed actually applied?",
      answer:
        "By reconciling against the platform, not against our file. Export-for-edit shows the state Ads Manager really holds; anything that differs from what we uploaded is a discrepancy we chase rather than assume away.",
      blocking: false,
    },
    {
      id: "review",
      group: "After it runs",
      task: "Review what to keep, fix, pause or expand",
      clientQuestion: "What do I get for the retainer each month?",
      answer: `A decision, backed by what changed. We measure where AI names you${
        ctx.probeCount
          ? ` — currently ${ctx.mentionRate}% across ${ctx.probeCount} live probes`
          : ""
      }, we spend against the answers where you are absent, and each month we either show movement or tell you the spend is not working. An agency that cannot say the second thing is not measuring.`,
      blocking: false,
    },
  ];

  return items;
}

export function progressOf(items: readonly ChecklistItem[], ticked: ReadonlySet<string>) {
  const blocking = items.filter((i) => i.blocking);
  return {
    done: items.filter((i) => ticked.has(i.id) || i.status === "done").length,
    total: items.length,
    blockersRemaining: blocking.filter((i) => !ticked.has(i.id) && i.status !== "done").length,
    canGoLive: blocking.every((i) => ticked.has(i.id) || i.status === "done"),
  };
}
