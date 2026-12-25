/**
 * How good edits are built, without their pictures. Each one was measured on an edit we rebuilt shot by shot:
 * where the drop is, how long shots stay, how near they are, and where it is calm.
 */

export const SHOT_SIZES = ["wide", "half", "close", "detail"] as const;
export type ShotSize = (typeof SHOT_SIZES)[number];

interface QuietShot {
  /** Share of the time before the drop */
  share: number;
  size: ShotSize;
  show: string;
}

interface LoudShot {
  beats: number;
  size: ShotSize;
  show: string;
}

export interface Blueprint {
  id: string;
  name: string;
  /** Which footage and song it suits */
  use_when: string;
  idea: string;
  before: { job: string; energy: string; shots: QuietShot[] };
  /** Seconds without a picture right before the drop */
  blackSec: number;
  after: { job: string; energy: string; phrase: LoudShot[] };
  ending: { job: string; shots: LoudShot[] };
  rules: string[];
}

export const BLUEPRINTS: Blueprint[] = [
  {
    id: "reckoning",
    name: "Reckoning",
    use_when: "A song that is quiet for 10 s or more and then hits hard. Footage with a relationship: someone with power and someone without, or two who love or hate each other.",
    idea: "A cold, still world breaks at the drop, and the picture after it is a different world: other colours, other light, other pace.",
    before: {
      job: "Make us feel for one person. Almost no movement and no effects; the tension comes from waiting.",
      energy: "still",
      shots: [
        { share: 0.15, size: "close", show: "the face of the one we feel for" },
        { share: 0.16, size: "wide", show: "how small they are in this place" },
        { share: 0.1, size: "detail", show: "a hand or an object that means something" },
        { share: 0.14, size: "half", show: "the other one, or what threatens them" },
        { share: 0.33, size: "close", show: "the longest hold of the whole edit: a face before the decision. Do not cut away" },
        { share: 0.12, size: "wide", show: "the last calm picture: everybody in their place" },
      ],
    },
    blackSec: 0.8,
    after: {
      job: "The world has turned. Show what broke loose, always wide, then half, then close.",
      energy: "violent",
      phrase: [
        { beats: 4, size: "wide", show: "the strongest picture of the footage: what broke loose" },
        { beats: 2, size: "half", show: "who did it" },
        { beats: 2, size: "close", show: "their face: rage or grief" },
        { beats: 4, size: "close", show: "the one we felt for before, now in this new light" },
        { beats: 2, size: "wide", show: "how big it is" },
        { beats: 2, size: "detail", show: "eyes, teeth, a blade, a hand" },
      ],
    },
    ending: { job: "Let it burn out.", shots: [{ beats: 4, size: "wide", show: "what is left" }, { beats: 6, size: "close", show: "the person from the first shot, changed" }] },
    rules: [
      "Two colour worlds: one look before the drop, its opposite after it. Nothing of the second one leaks into the first.",
      "The first shot and the last one show the same person, so we see what it did to them.",
      "Before the drop no shakes, flashes or fast ramps at all.",
    ],
  },
  {
    id: "duel",
    name: "Duel",
    use_when: "Fights, chases and contests: two sides that act on each other, with fast movement in the footage.",
    idea: "Someone gets ready, changes at the drop, and then every shot answers the one before it: blow, reaction, blow.",
    before: {
      job: "A ritual of getting ready. We know what is coming and wait for it.",
      energy: "slow, with weight",
      shots: [
        { share: 0.33, size: "half", show: "the hero, calm, alone" },
        { share: 0.21, size: "detail", show: "hands getting ready: a grip, a knot, a weapon" },
        { share: 0.3, size: "half", show: "the hero stands up or turns" },
        { share: 0.16, size: "detail", show: "the eyes. Push in slowly until the drop" },
      ],
    },
    blackSec: 0,
    after: {
      job: "Blow and answer. Hero and rival take turns, and each movement goes on into the next shot.",
      energy: "fast, never even",
      phrase: [
        { beats: 1, size: "half", show: "the hero lets go: the biggest movement of the footage" },
        { beats: 1.5, size: "wide", show: "the distance between the two" },
        { beats: 0.5, size: "detail", show: "a foot, a hand or a blade starts to move" },
        { beats: 1.5, size: "close", show: "the hero's face" },
        { beats: 1.5, size: "close", show: "the rival's face" },
        { beats: 0.5, size: "wide", show: "the attack" },
        { beats: 1.5, size: "half", show: "the rival is hit or dodges" },
        { beats: 1.5, size: "wide", show: "both in one picture" },
        { beats: 0.5, size: "detail", show: "impact" },
        { beats: 2, size: "half", show: "the biggest hit of the phrase" },
        { beats: 2, size: "close", show: "sudden calm: a look, held" },
      ],
    },
    ending: { job: "Afterwards. The silence says who won.", shots: [{ beats: 6, size: "half", show: "the one who lost, or the price of it" }, { beats: 6, size: "wide", show: "the empty place" }] },
    rules: [
      "Long and short take turns: never three shots of the same length in a row.",
      "The end of each phrase is a held look. Without it the hits stop meaning anything.",
      "Join shots along the movement: what leaves to the right goes on to the right.",
    ],
  },
  {
    id: "entrance",
    name: "Entrance",
    use_when: "One character with charm or power, a steady beat and many different looks or places of the same person.",
    idea: "Somebody asks who could do it. The drop is the answer: the character walks in, and then it is one pose for every beat.",
    before: {
      job: "Build the question with everybody except the hero: the place, the rivals, the people who wait.",
      energy: "curious",
      shots: [
        { share: 0.16, size: "half", show: "the one to beat, or the people who wait" },
        { share: 0.3, size: "wide", show: "how strong they are, or how big this place is" },
        { share: 0.15, size: "wide", show: "the same from far away" },
        { share: 0.12, size: "detail", show: "eyes that see something coming" },
        { share: 0.12, size: "half", show: "their doubt" },
        { share: 0.15, size: "half", show: "the hero for the first time, not doing anything yet" },
      ],
    },
    blackSec: 0,
    after: {
      job: "One character, a pose for each beat, always another place or angle.",
      energy: "steady and sure",
      phrase: [
        { beats: 1, size: "close", show: "the entrance: the most iconic picture there is" },
        { beats: 1, size: "half", show: "pose" },
        { beats: 1, size: "half", show: "pose, other side" },
        { beats: 1, size: "wide", show: "whole figure" },
        { beats: 1, size: "close", show: "face" },
        { beats: 1, size: "detail", show: "glasses, hand, hair: what makes this character" },
        { beats: 2, size: "half", show: "eyes closed or looking away: a breath" },
        { beats: 1, size: "wide", show: "other place, other light" },
        { beats: 1, size: "half", show: "movement" },
        { beats: 1, size: "wide", show: "whole figure in the place" },
        { beats: 1, size: "detail", show: "a gesture" },
        { beats: 2, size: "close", show: "straight into the camera, held" },
      ],
    },
    ending: { job: "Gone as easily as they came.", shots: [{ beats: 4, size: "wide", show: "walking away, or a last look" }] },
    rules: [
      "Every shot after the drop shows the same character. No other face takes a beat.",
      "The rhythm is even on purpose, so what changes is the place, the light and the side they look to.",
      "One breath in the middle of each phrase.",
    ],
  },
];
