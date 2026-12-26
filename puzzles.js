/* ==========================================================
   tala — puzzles (PLACEHOLDERS)
   These get replaced by the real puzzles from the spreadsheet.

   Each day has four puzzles, one per color:
     green  = mental math  (3 questions, easy → harder)
     purple = pattern      (3 questions, easy → harder)
     yellow = Collatz      (just give a starting number; the answer is computed)
     blue   = challenge    (1 question)

   Answers are written as text: "42", "-3", "3/4", "2.5"
   ========================================================== */

// Day #1 of tala. The puzzle switches every day at 3am ET.
const TALA_LAUNCH_DATE = "2026-12-25";

const TALA_PUZZLES = [
  {
    green: [
      { q: "12 + 29", a: "41" },
      { q: "47 × 6", a: "282" },
      { q: "15% of 240", a: "36" },
    ],
    purple: [
      { q: "2, 4, 6, 8, ?", a: "10" },
      { q: "1, 4, 9, 16, ?", a: "25" },
      { q: "2, 6, 12, 20, 30, ?", a: "42" },
    ],
    yellow: { start: 6 },
    blue:   { q: "A rectangle's length is twice its width, and its perimeter is 30. What is its area?", a: "50" },
  },
  {
    green: [
      { q: "56 + 37", a: "93" },
      { q: "144 ÷ 12", a: "12" },
      { q: "18 × 15", a: "270" },
    ],
    purple: [
      { q: "5, 10, 15, 20, ?", a: "25" },
      { q: "1, 1, 2, 3, 5, 8, ?", a: "13" },
      { q: "1, 3, 7, 15, 31, ?", a: "63" },
    ],
    yellow: { start: 7 },
    blue:   { q: "How many positive whole numbers divide 36 evenly?", a: "9" },
  },
  {
    green: [
      { q: "100 − 37", a: "63" },
      { q: "25 × 16", a: "400" },
      { q: "999 × 7", a: "6993" },
    ],
    purple: [
      { q: "10, 8, 6, 4, ?", a: "2" },
      { q: "3, 9, 27, 81, ?", a: "243" },
      { q: "1, 2, 6, 24, 120, ?", a: "720" },
    ],
    yellow: { start: 12 },
    blue:   { q: "What is the sum of the first 20 positive odd numbers?", a: "400" },
  },
];
