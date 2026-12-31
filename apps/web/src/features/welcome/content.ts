/**
 * The welcome page (/welcome): one link Primolar sends a clinic's Owner, who forwards it to the staff. It is the same page
 * for every clinic and holds nothing private, so it needs no sign-in and no API.
 * Lesson times are the video's own: change them with the video (content.test.ts checks the files are there).
 */
export type PersonId = "owner" | "admin" | "dentist" | "front-desk" | "parent";

export interface Lesson {
  title: string;
  /** Seconds into the video. */
  at: number;
}

export interface Person {
  id: PersonId;
  name: string;
  /** In the reader's own words, so nobody has to know what "Admin" means. */
  line: string;
  /** Tile and header colours: always a token pair that passes AA in both themes. */
  tone: string;
  seconds: number;
  guidePages: number;
  signIn: string;
  /** Said under the lessons, when one of them is not true for every clinic. */
  note?: string;
  lessons: readonly Lesson[];
}

const FIRST_SIGN_IN = "Sign in the first time";
const STAFF_SIGN_IN = "Sign in with your email and the temporary password from your Owner.";

export const PEOPLE: readonly Person[] = [
  {
    id: "owner",
    name: "Owner",
    line: "I own the clinic",
    tone: "bg-crayon-orange text-on-crayon",
    seconds: 110,
    guidePages: 29,
    signIn: "Sign in with your email and the temporary password from Primolar.",
    lessons: [
      { title: FIRST_SIGN_IN, at: 4.92 },
      { title: "Add your logo and colour", at: 25.79 },
      { title: "Add your staff", at: 41.64 },
      { title: "Set your prices and chairs", at: 62.28 },
      { title: "Read your dashboard", at: 83.45 },
    ],
  },
  {
    id: "admin",
    name: "Admin",
    line: "I manage a branch",
    tone: "bg-crayon-lime text-on-crayon",
    seconds: 118,
    guidePages: 20,
    signIn: STAFF_SIGN_IN,
    lessons: [
      { title: FIRST_SIGN_IN, at: 4.49 },
      { title: "Switch branch", at: 25.19 },
      { title: "See your branch’s money", at: 38.82 },
      { title: "Give a refund", at: 53.87 },
      { title: "Answer a privacy request", at: 84.81 },
    ],
  },
  {
    id: "dentist",
    name: "Dentist",
    line: "I treat the children",
    tone: "bg-crayon-teal text-on-crayon",
    seconds: 105,
    guidePages: 27,
    signIn: STAFF_SIGN_IN,
    lessons: [
      { title: FIRST_SIGN_IN, at: 4.45 },
      { title: "Start a visit", at: 25.15 },
      { title: "Chart a tooth", at: 37.92 },
      { title: "Write and sign a note", at: 50.81 },
      { title: "Plan and finish", at: 77.86 },
    ],
  },
  {
    id: "front-desk",
    name: "Front desk",
    line: "I book visits and take payments",
    tone: "bg-crayon-pink text-on-crayon",
    seconds: 118,
    guidePages: 28,
    signIn: STAFF_SIGN_IN,
    lessons: [
      { title: FIRST_SIGN_IN, at: 4.64 },
      { title: "Add a new patient", at: 25.34 },
      { title: "Invite the parent", at: 54.69 },
      { title: "Book a visit", at: 71.01 },
      { title: "Take a payment", at: 86.38 },
    ],
  },
  {
    id: "parent",
    name: "Parent",
    line: "My child goes to this clinic",
    tone: "bg-second text-surface",
    seconds: 87,
    guidePages: 19,
    signIn: "First time? Scan the QR code at your clinic, or open the link they sent you, to make your password. After that, sign in here.",
    note: "Some clinics take bookings by phone only.",
    lessons: [
      { title: "Open your invite", at: 4.37 },
      { title: "Confirm the next visit", at: 25.69 },
      { title: "Ask for an appointment", at: 44.59 },
      { title: "Check your bills", at: 65.31 },
    ],
  },
];

export const personById = (id: string) => PEOPLE.find((p) => p.id === id);

export const faceUrl = (id: PersonId) => `/onboarding/${id}.svg`;
export const videoUrl = (id: PersonId) => `/onboarding/${id}.mp4`;
export const guideUrl = (id: PersonId) => `/onboarding/primolar-guide-${id}.pdf`;

/** 105 → "1 min 45 sec": plain words, not 1:45, which reads like a clock. */
export const lengthInWords = (seconds: number) => `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;

/** The lesson playing at `time`: the last one that has started. -1 during the opening card. */
export const lessonAt = (lessons: readonly Lesson[], time: number) => lessons.findLastIndex((l) => l.at <= time + 0.05);
