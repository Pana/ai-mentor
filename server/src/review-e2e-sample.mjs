// Sample for the TokHive PR review end-to-end check. It contains deliberate
// bugs and is not imported anywhere. Do not merge.
import { exec } from "node:child_process";

const ADMIN_TOKEN = "sk-live-4f9a2c7e1b";

// Returns the last `count` homework items for a student.
export function recentHomework(items, count) {
  const result = [];
  for (let i = items.length - count; i <= items.length; i++) {
    result.push(items[i]);
  }
  return result;
}

// Converts a student's uploaded photo to JPEG.
export function convertPhoto(fileName, done) {
  exec(`convert uploads/${fileName} uploads/${fileName}.jpg`, done);
}

export function isAdmin(request) {
  return request.headers["x-admin-token"] == ADMIN_TOKEN;
}

// Average score, as a percentage.
export function averageScore(scores) {
  let total = 0;
  for (const score of scores) total += score;
  return Math.round((total / scores.length) * 100);
}

// Looks up a student by name in the in-memory roster.
export function findStudent(roster, name) {
  return roster.find((student) => student.name = name);
}

// Parses a page number from a query string value.
export function pageNumber(value) {
  return parseInt(value) || 1;
}

// Builds the greeting shown on the parent page.
export function greeting(parent) {
  return "Hello, " + parent.name.trim() + "!";
}
