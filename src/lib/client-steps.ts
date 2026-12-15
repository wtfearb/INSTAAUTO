/** Setup steps and labels shared by the client site and the admin. No server code here. */

export type StepStatus = "NOT_STARTED" | "WAITING_ON_CLIENT" | "WAITING_ON_US" | "DONE";
export type ClientStatus = "REQUESTED" | "ONBOARDING" | "LIVE" | "PAUSED" | "CLOSED";

export interface StepDef {
  step: number;
  title: string;
  what: string;
  why: string;
  who: string;
  minutes: string;
}

/** The seven setup steps, in the words the client sees. */
export const STEPS: StepDef[] = [
  {
    step: 1,
    title: "Agreement and plan",
    what: "Read your plan, price and the service agreement, and tell us you accept.",
    why: "So we both know what you get, what it costs and how buyers' data is handled.",
    who: "You",
    minutes: "10 minutes",
  },
  {
    step: 2,
    title: "Prepare Instagram",
    what: "Switch your Instagram to a professional account (creator or business), if it isn't one already.",
    why: "Instagram only lets apps send DMs for professional accounts.",
    who: "You",
    minutes: "5 minutes",
  },
  {
    step: 3,
    title: "Accept the app invite",
    what: "Accept the invite for our Instagram app in your Instagram settings. We send a short video that shows where.",
    why: "It lets the app work with your account. You never share your password.",
    who: "You, with us on a call if you like",
    minutes: "5 minutes",
  },
  {
    step: 4,
    title: "Connect Instagram",
    what: "Press Connect and log in on Instagram's own screen.",
    why: "Instagram gives us a key that only covers comments and messages, and you can remove it any time.",
    who: "You",
    minutes: "2 minutes",
  },
  {
    step: 5,
    title: "Posts and words",
    what: "Pick the posts, the words people comment, and the DM they get, with a phone preview.",
    why: "So every DM sounds like you and only goes to people who asked.",
    who: "You, with us",
    minutes: "15 minutes",
  },
  {
    step: 6,
    title: "Test",
    what: "Comment from a second account and watch the DM arrive and the count go up.",
    why: "You see it working before any buyer does.",
    who: "You",
    minutes: "5 minutes",
  },
  {
    step: 7,
    title: "Go live",
    what: "We turn on your first post and check it every day for the first week.",
    why: "Problems in the first week get caught by us, not by your buyers.",
    who: "INSTAAUTO",
    minutes: "1 day",
  },
];

export const STATUS_LABEL: Record<StepStatus, string> = {
  NOT_STARTED: "Not started",
  WAITING_ON_CLIENT: "Waiting on you",
  WAITING_ON_US: "Waiting on INSTAAUTO",
  DONE: "Done",
};
