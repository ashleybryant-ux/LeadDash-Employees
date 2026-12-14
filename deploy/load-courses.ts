import "dotenv/config";
import fs from "node:fs";
import * as db from "../server/db";
import * as tr from "../server/work/training";
import * as sops from "../server/employees/sops";
import { SOP_AREAS } from "../drizzle/schema";

/**
 * Loads course files into workspaces on deploy.
 *
 *   npx tsx deploy/load-courses.ts --all                     (every file in deploy/courses/workspaces.json)
 *   npx tsx deploy/load-courses.ts "Workspace Name" file.json
 *
 * A course or an SOP whose title is already in the workspace is left alone,
 * so running it again adds nothing. Nobody is enrolled by a load: an owner or
 * admin decides who takes each course. SOPs arrive as drafts in the Handbook.
 */

type Quiz = { question: string; options: string[]; answer: number; right?: string; wrong?: string };
type FileModule = { title: string; summary?: string; videoUrl?: string; steps?: string[]; quiz?: Quiz | null; practice?: string };
type FileCourse = { title: string; blurb?: string; word?: string; color?: string; modules?: FileModule[] };
type FileSop = { title: string; area?: string; follows?: string; when?: string; steps?: { title: string; detail?: string }[] };
export type CourseFile = { courses?: FileCourse[]; sops?: FileSop[] };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Checks the whole file first, so a bad file adds nothing. */
function check(file: CourseFile) {
  for (const c of file.courses ?? []) {
    if (!c.title?.trim()) throw new Error("A course has no title.");
    for (const m of c.modules ?? []) {
      if (!m.title?.trim()) throw new Error(`A module in "${c.title}" has no title.`);
      if (m.quiz && (!Array.isArray(m.quiz.options) || m.quiz.options.length < 2 || m.quiz.answer < 0 || m.quiz.answer >= m.quiz.options.length)) throw new Error(`The quick check in "${m.title}" points at an answer that is not there.`);
    }
  }
  for (const s of file.sops ?? []) if (!s.title?.trim()) throw new Error("An SOP has no title.");
}

export function loadCourseFile(orgId: number, file: CourseFile, by = "LeadDash") {
  check(file);
  const haveCourses = tr.courses(orgId).map((c) => c.title);
  const haveSops = db.sops.list(orgId).map((s) => s.title);
  let courses = 0;
  let sopCount = 0;
  for (const c of file.courses ?? []) {
    if (haveCourses.some((t) => same(t, c.title))) continue;
    const made = tr.createCourse(orgId, { title: c.title.trim().slice(0, 120), blurb: (c.blurb ?? "").slice(0, 600), word: (c.word ?? "").slice(0, 24), color: /^#[0-9a-f]{6}$/i.test(c.color ?? "") ? c.color! : "#0d3b2e", trainerUserId: null }, by);
    for (const m of c.modules ?? []) {
      tr.addModule(orgId, made.id, {
        title: m.title.trim().slice(0, 160),
        summary: (m.summary ?? "").slice(0, 2000),
        videoUrl: (m.videoUrl ?? "").slice(0, 600),
        steps: (m.steps ?? []).slice(0, 30).map((s) => String(s).slice(0, 1000)),
        quiz: m.quiz ? { question: m.quiz.question, options: m.quiz.options, answer: m.quiz.answer, right: m.quiz.right ?? "Correct.", wrong: m.quiz.wrong ?? "Not quite. Read the steps again." } : null,
        practice: (m.practice ?? "").slice(0, 2000),
      });
    }
    haveCourses.push(c.title);
    courses++;
  }
  for (const s of file.sops ?? []) {
    if (haveSops.some((t) => same(t, s.title))) continue;
    const area = (SOP_AREAS as readonly string[]).includes(s.area ?? "") ? (s.area as (typeof SOP_AREAS)[number]) : "front_desk";
    sops.create(orgId, { title: s.title, area, follows: s.follows ?? "", when: s.when ?? "", steps: (s.steps ?? []).slice(0, 60).map((x) => ({ title: x.title, detail: x.detail ?? "", imageUrl: null })) }, by, { kind: "manual", note: "Loaded on deploy" });
    haveSops.push(s.title);
    sopCount++;
  }
  return { courses, sops: sopCount };
}

const say = (r: { courses: number; sops: number }) => (r.courses || r.sops ? `${r.courses} course${r.courses === 1 ? "" : "s"} and ${r.sops} SOP${r.sops === 1 ? "" : "s"} added` : "already loaded");

async function loadAll() {
  const map = JSON.parse(fs.readFileSync("deploy/courses/workspaces.json", "utf8")) as Record<string, string[]>;
  const files = Object.entries(map);
  if (!files.length) return console.log("  no course files to load");
  const orgs = await db.listOrganizations();
  for (const [file, names] of files) {
    for (const name of names) {
      const org = orgs.find((o) => same(o.name, name));
      if (!org) {
        console.log(`  ${file}: no workspace named "${name}" (skipped)`);
        continue;
      }
      try {
        console.log(`  ${org.name} <- ${file}: ${say(loadCourseFile(org.id, JSON.parse(fs.readFileSync(`deploy/courses/${file}`, "utf8"))))}`);
      } catch (e) {
        console.log(`  ${org.name} <- ${file}: NOT LOADED. ${(e as Error).message}`);
      }
    }
  }
}

async function main() {
  if (process.argv[2] === "--all") return loadAll();
  const [name, file] = process.argv.slice(2);
  if (!name || !file) throw new Error('Use: npx tsx deploy/load-courses.ts --all   or   npx tsx deploy/load-courses.ts "Workspace Name" file.json');
  const org = (await db.listOrganizations()).find((o) => same(o.name, name));
  if (!org) throw new Error(`No workspace named "${name}".`);
  const path = fs.existsSync(file) ? file : `deploy/courses/${file}`;
  console.log(`  ${org.name} <- ${file}: ${say(loadCourseFile(org.id, JSON.parse(fs.readFileSync(path, "utf8"))))}`);
}

if (process.argv[1] && process.argv[1].endsWith("load-courses.ts")) {
  main().then(() => process.exit(0), (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
